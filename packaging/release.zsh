#!/usr/bin/env zsh
# Builds the release files of sjurygg2go into <out-dir>:
#   sjurygg2go-<version>-chromium.zip (Vivaldi and Chrome), sjurygg2go-<version>-firefox.zip,
#   sjurygg2go-host-<version>-x86_64-linux.tar.gz (host, LICENSE, THIRD-PARTY-LICENSES.txt), SHA256SUMS.
# Usage: zsh packaging/release.zsh <version> <out-dir>
# <out-dir> must not exist. Set CARGO to a cargo of Rust 1.99 or later when `cargo` is older, for example
# CARGO=cargo-1.100.0 RUSTC=/usr/lib/rust/1.100.0/bin/rustc.
# The files contain no path of the build user: the host is built with --remap-path-prefix and stripped, and the
# archives have owner 0 and group 0. The script stops with an error when a file contains a path in /home or the
# login name.
emulate -L zsh
setopt err_exit pipe_fail no_unset

(( $# == 2 )) || { print -u2 'usage: zsh packaging/release.zsh <version> <out-dir>'; exit 2 }
v=$1
out=${2:a}
[[ $v =~ '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' ]] || { print -u2 "not a version: $v"; exit 2 }
[[ ! -e $out ]] || { print -u2 "$out exists"; exit 2 }
repo=${0:A:h:h}
login=${USER:-$(id -un)}
cargo_home=${CARGO_HOME:-$HOME/.cargo}

# The last matching --remap-path-prefix wins: the more exact folders come after $HOME.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$cargo_home/registry/src=/cargo/registry \
--remap-path-prefix=$cargo_home/git/checkouts=/cargo/git --remap-path-prefix=$repo=/build/sjurygg2go"
${CARGO:-cargo} build --release --locked --manifest-path $repo/host/Cargo.toml
target=${CARGO_TARGET_DIR:-$repo/host/target}

# B2TV_RELEASE=1: no test hook in the popup (extension/build.mjs). Run `npm run build` again before the browser tests.
(cd $repo && B2TV_RELEASE=1 npm run -s build)

mkdir -p $out/stage
host=sjurygg2go-host-$v-x86_64-linux
mkdir $out/stage/$host
cp $target/release/sjurygg2go-host $repo/LICENSE $out/stage/$host/
# The licences of the Rust crates in the host require their notices in a binary distribution.
python3 -I $repo/packaging/third-party.py $out/stage/$host/THIRD-PARTY-LICENSES.txt
for b in chromium firefox; do
  # -X: no Unix user and group IDs in the zip.
  (cd $repo/extension/dist/$b && zip -q -X -r $out/sjurygg2go-$v-$b.zip .)
done
tar --owner=0 --group=0 --numeric-owner --sort=name -C $out/stage -czf $out/$host.tar.gz $host

# Checks: no path of the build user in the files and in the archive lists. Relative names: the lists show them.
cd $out
leak() { grep -aE -e '/home[/]' -e "\\b$login\\b" }
if strings -a stage/$host/sjurygg2go-host | leak; then print -u2 'the host has a user path'; exit 1; fi
if leak < stage/$host/THIRD-PARTY-LICENSES.txt; then print -u2 'THIRD-PARTY-LICENSES.txt has a user path'; exit 1; fi
if tar -tvzf $host.tar.gz | leak; then print -u2 'the tar list has a user name'; exit 1; fi
for b in chromium firefox; do
  if unzip -Z -l sjurygg2go-$v-$b.zip | leak; then print -u2 "the $b zip list has a user name"; exit 1; fi
  if grep -rlaE -e '/home[/]' -e "\\b$login\\b" $repo/extension/dist/$b; then print -u2 "the $b build has a user path"; exit 1; fi
done
if grep -L 'param = false ?' $repo/extension/dist/*/popup.js | grep -q .; then print -u2 'the popup test hook is on'; exit 1; fi
rm -r stage
sha256sum -- *.zip *.tar.gz > SHA256SUMS
print "release files in $out:"
ls -l $out
