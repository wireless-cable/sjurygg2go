//! sjurygg2go-host: the native-messaging host of the sjurygg2go extensions (ARCHITECTURE.md §4).

mod install;
mod proto;
mod sjurygg;

use proto::{Event, MAX_IN, MAX_OUT, Refusal};
use std::io::{self, Read, Write};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{Semaphore, mpsc};

/// Requests that run at the same time. The read loop waits for a free permit, so stdin backs up into the browser.
const MAX_TASKS: usize = 16;

#[derive(Debug)]
enum ReadError {
    Io(io::Error),
    /// The message was larger than `MAX_IN`. Its body was read and dropped, so the next read starts on a frame.
    TooLarge(u32),
}

impl From<io::Error> for ReadError {
    fn from(e: io::Error) -> Self {
        ReadError::Io(e)
    }
}

/// Reads one frame: a 32-bit length in native byte order, then that many bytes.
/// Gives `None` when the input ends before a full length, which is how the browser closes the port.
fn read_message(r: &mut impl Read) -> Result<Option<Vec<u8>>, ReadError> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let len = u32::from_ne_bytes(len);
    if len > MAX_IN {
        let dropped = io::copy(&mut r.take(u64::from(len)), &mut io::sink())?;
        if dropped < u64::from(len) {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof).into());
        }
        return Err(ReadError::TooLarge(len));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body)?;
    Ok(Some(body))
}

/// Writes one frame. Refuses a message larger than `MAX_OUT` and then writes nothing.
fn write_message(w: &mut impl Write, msg: &[u8]) -> io::Result<()> {
    if msg.len() > MAX_OUT {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "message to the browser is larger than 1 MiB",
        ));
    }
    let len = u32::try_from(msg.len()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    w.write_all(&len.to_ne_bytes())?;
    w.write_all(msg)?;
    w.flush()
}

/// Never panics: a write error on stderr is dropped (`eprintln!` would panic).
fn log(msg: &str) {
    let _ = writeln!(io::stderr(), "sjurygg2go-host: {msg}");
}

fn main() {
    // `args_os`: a non-UTF-8 argument must not panic.
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    // The browser starts the host with its own arguments (the origin, or the manifest path and the extension ID).
    if args
        .first()
        .is_some_and(|a| a == "install" || a == "uninstall")
    {
        let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
        std::process::exit(install::run(&args, home.as_deref()));
    }
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(e) => return log(&format!("cannot start: {e}")),
    };
    rt.block_on(serve());
    // The stdin reader has ended. Do not wait for a D-Bus call that is still open.
    rt.shutdown_timeout(Duration::from_millis(100));
}

/// ARCHITECTURE.md §4.3: a stdin reader and a stdout writer, joined by channels. Ends when stdin closes.
async fn serve() {
    let (out_tx, mut out_rx) = mpsc::channel::<Event>(64);
    tokio::task::spawn_blocking(move || {
        let mut stdout = io::stdout().lock();
        while let Some(event) = out_rx.blocking_recv() {
            if let Err(e) = write_message(&mut stdout, &event.to_json()) {
                log(&format!("answer not sent: {e}"));
                if e.kind() != io::ErrorKind::InvalidInput {
                    break;
                }
            }
        }
    });
    let (in_tx, mut in_rx) = mpsc::channel(8);
    tokio::task::spawn_blocking(move || {
        let mut stdin = io::stdin().lock();
        loop {
            let r = read_message(&mut stdin);
            let end = matches!(r, Ok(None) | Err(ReadError::Io(_)));
            if let Err(ReadError::Io(e)) = &r {
                log(&format!("stdin: {e}"));
            }
            if end || in_tx.blocking_send(r).is_err() {
                break;
            }
        }
    });

    let daemon = Arc::new(sjurygg::Daemon::connect().await);
    // The subscriptions exist before the first request is read.
    let watch = match daemon.clone().watch(out_tx.clone()).await {
        Ok(task) => Some(task),
        Err(e) => {
            log(&format!("no sjuryggd events: {e}"));
            None
        }
    };
    let tasks = Arc::new(Semaphore::new(MAX_TASKS));
    while let Some(frame) = in_rx.recv().await {
        let body = match frame {
            Ok(Some(body)) => body,
            Err(ReadError::TooLarge(len)) => {
                log(&format!("message of {len} bytes refused"));
                let e = Refusal::new("invalid_message", "message is larger than 2 MiB");
                let _ = out_tx.send(Event::answer(None, Err(e))).await;
                continue;
            }
            Ok(None) | Err(ReadError::Io(_)) => break,
        };
        let (id, req) = match proto::parse(&body) {
            (Some(id), Ok(req)) => {
                log(&proto::log_line(id, &req));
                (id, req)
            }
            (id, Err(e)) => {
                log(&format!("request {id:?} refused: {}", e.code));
                let _ = out_tx.send(Event::answer(id, Err(e))).await;
                continue;
            }
            (None, Ok(_)) => continue,
        };
        // ponytail: requests run in any order. The capture must send the capture.chunk messages of a session through one
        // ordered task, or the bytes reach the pipe out of order.
        let Ok(permit) = tasks.clone().acquire_owned().await else {
            break;
        };
        let (daemon, out) = (daemon.clone(), out_tx.clone());
        tokio::spawn(async move {
            let mut permit = Some(permit);
            let event = daemon.request(id, req, &mut permit).await;
            if let Event::Result { error: Some(e), .. } = &event {
                log(&format!("request {id}: {}", e.code));
            }
            // After the device list: one `session` push per session that exists now (ARCHITECTURE.md §4.1).
            let list = matches!(event, Event::Devices { id: Some(_), .. });
            let _ = out.send(event).await;
            if list {
                daemon.push_sessions(&out).await;
            }
        });
    }
    if let Some(w) = watch {
        w.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::error::Error;
    use std::io::Cursor;

    type TestResult = Result<(), Box<dyn Error>>;

    fn frame(body: &[u8]) -> Vec<u8> {
        let mut v = (body.len() as u32).to_ne_bytes().to_vec();
        v.extend_from_slice(body);
        v
    }

    fn read(r: &mut Cursor<Vec<u8>>) -> Result<Option<Vec<u8>>, Box<dyn Error>> {
        read_message(r).map_err(|e| format!("{e:?}").into())
    }

    #[test]
    fn write_then_read_gives_the_message() -> TestResult {
        let mut buf = Vec::new();
        write_message(&mut buf, br#"{"v":1}"#)?;
        assert_eq!(buf, frame(br#"{"v":1}"#));
        assert_eq!(&buf[..4], &7u32.to_ne_bytes());
        assert_eq!(read(&mut Cursor::new(buf))?, Some(br#"{"v":1}"#.to_vec()));
        Ok(())
    }

    #[test]
    fn reads_messages_in_sequence_then_end() -> TestResult {
        let mut input = frame(b"a");
        input.extend(frame(b""));
        input.extend(frame(b"bc"));
        let mut r = Cursor::new(input);
        assert_eq!(read(&mut r)?, Some(b"a".to_vec()));
        assert_eq!(read(&mut r)?, Some(Vec::new()));
        assert_eq!(read(&mut r)?, Some(b"bc".to_vec()));
        assert_eq!(read(&mut r)?, None);
        Ok(())
    }

    #[test]
    fn empty_or_short_length_is_the_end() -> TestResult {
        assert_eq!(read(&mut Cursor::new(Vec::new()))?, None);
        assert_eq!(read(&mut Cursor::new(vec![1, 0]))?, None);
        Ok(())
    }

    #[test]
    fn short_body_is_an_error() {
        let mut input = frame(b"abcdef");
        input.truncate(6);
        let r = read_message(&mut Cursor::new(input));
        assert!(matches!(r, Err(ReadError::Io(e)) if e.kind() == io::ErrorKind::UnexpectedEof));
    }

    #[test]
    fn message_at_the_limit_is_read() -> TestResult {
        let body = vec![b'x'; MAX_IN as usize];
        assert_eq!(
            read(&mut Cursor::new(frame(&body)))?.map(|b| b.len()),
            Some(MAX_IN as usize)
        );
        Ok(())
    }

    #[test]
    fn too_large_message_is_refused_and_the_next_one_is_read() -> TestResult {
        let mut input = frame(&vec![b'x'; MAX_IN as usize + 1]);
        input.extend(frame(b"next"));
        let mut r = Cursor::new(input);
        assert!(matches!(read_message(&mut r), Err(ReadError::TooLarge(n)) if n == MAX_IN + 1));
        assert_eq!(read(&mut r)?, Some(b"next".to_vec()));
        Ok(())
    }

    #[test]
    fn huge_length_with_no_body_is_an_error_not_an_allocation() {
        let r = read_message(&mut Cursor::new(u32::MAX.to_ne_bytes().to_vec()));
        assert!(matches!(r, Err(ReadError::Io(e)) if e.kind() == io::ErrorKind::UnexpectedEof));
    }

    #[test]
    fn write_limit() -> TestResult {
        let mut buf = Vec::new();
        write_message(&mut buf, &vec![b'x'; MAX_OUT])?;
        assert_eq!(buf.len(), MAX_OUT + 4);
        let mut buf = Vec::new();
        assert!(write_message(&mut buf, &vec![b'x'; MAX_OUT + 1]).is_err());
        assert!(buf.is_empty());
        Ok(())
    }
}
