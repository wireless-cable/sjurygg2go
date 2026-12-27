# Real key presses on the X server of $DISPLAY through XTEST (libXtst), for native dialogs and browser pages that
# the automation protocols cannot reach. Usage: python3 -I xkey.py Tab shift+Tab Return space
# Only for the Xvfb server of run.zsh: the script refuses a display below :100.
import ctypes, os, sys, time

disp = os.environ.get("DISPLAY", "")
if not disp.startswith(":") or int(disp[1:].split(".")[0]) < 100:
    sys.exit(f"xkey.py: refuse DISPLAY {disp!r}: only the test Xvfb (:100 or more)")
x = ctypes.CDLL("libX11.so.6")
xt = ctypes.CDLL("libXtst.so.6")
x.XOpenDisplay.restype = ctypes.c_void_p
x.XStringToKeysym.restype = ctypes.c_ulong
x.XKeysymToKeycode.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
xt.XTestFakeKeyEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_int, ctypes.c_ulong]
x.XFlush.argtypes = [ctypes.c_void_p]
d = x.XOpenDisplay(disp.encode())
if not d:
    sys.exit(f"xkey.py: cannot open {disp}")


def code(name):
    k = x.XKeysymToKeycode(d, x.XStringToKeysym({"shift": b"Shift_L", "ctrl": b"Control_L"}.get(name, name.encode())))
    if not k:
        sys.exit(f"xkey.py: unknown key {name}")
    return k


for combo in sys.argv[1:]:
    keys = [code(k) for k in combo.split("+")]
    for k in keys:
        xt.XTestFakeKeyEvent(d, k, 1, 0)
    for k in reversed(keys):
        xt.XTestFakeKeyEvent(d, k, 0, 0)
    x.XFlush(d)
    time.sleep(0.15)
