"""
launch.py — Combined launcher for Selection Studio.
  Starts server.py (Flask on 7788) as a subprocess,
  then opens the browser automatically.

Run:  python launch.py
"""
import subprocess, sys, time, webbrowser, os
from pathlib import Path

HERE = Path(__file__).parent

def main():
    print("Starting Selection Studio…")
    proc = subprocess.Popen(
        [sys.executable, str(HERE / "server.py")],
        cwd=str(HERE),
    )
    print("Waiting for server to start…")
    # Give Flask a moment to bind
    import urllib.request, urllib.error
    for attempt in range(20):
        time.sleep(0.8)
        try:
            urllib.request.urlopen("http://127.0.0.1:7790/health", timeout=2)
            print("Server ready.")
            break
        except Exception:
            pass
    else:
        print("Server did not start in time. Check for errors above.")

    webbrowser.open("http://127.0.0.1:7790")
    print("Browser opened at http://127.0.0.1:7790")
    print("Press Ctrl+C to stop.")
    try:
        proc.wait()
    except KeyboardInterrupt:
        proc.terminate()
        print("\nStopped.")

if __name__ == "__main__":
    main()
