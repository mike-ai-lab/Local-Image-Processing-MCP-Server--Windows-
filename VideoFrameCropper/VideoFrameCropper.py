import tkinter as tk
from tkinter import filedialog, messagebox
import subprocess, os, re, tempfile

FFMPEG  = r"C:\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffmpeg.exe"
FFPROBE = r"C:\ffmpeg\ffmpeg-8.1.1-essentials_build\bin\ffprobe.exe"

PREVIEW_MAX_W = 1200


class Cropper:
    def __init__(self, root):
        self.root = root
        root.title("Video Frame Cropper")
        root.geometry("1000x720")
        root.minsize(760, 560)
        root.configure(bg="#15171b")

        self.video      = None
        self.duration   = 0
        self.src_w      = 0   # actual pixel width of video frames (after SAR, as seen in preview)
        self.src_h      = 0
        self.tkimg      = None
        self.crop       = [0.0, 0.0, 1.0, 1.0]  # normalised [l, t, r, b]
        self.drag       = None
        self.display    = None
        self.photo_path = os.path.join(tempfile.gettempdir(), "vcrop_preview.png")

        # top bar
        top = tk.Frame(root, bg="#1e2126", height=54)
        top.pack(fill="x")
        tk.Button(top, text="LOAD VIDEO",          command=self.load,   bg="#2d3138", fg="white", relief="flat", padx=16, pady=8).pack(side="left",  padx=12, pady=10)
        tk.Button(top, text="RESET",               command=self.reset,  bg="#2d3138", fg="white", relief="flat", padx=14, pady=8).pack(side="left",  pady=10)
        tk.Button(top, text="EXPORT CROPPED VIDEO",command=self.export, bg="#2878ff", fg="white", relief="flat", padx=18, pady=8).pack(side="right", padx=12, pady=10)

        # canvas
        self.canvas = tk.Canvas(root, bg="#090a0c", highlightthickness=0)
        self.canvas.pack(fill="both", expand=True, padx=14, pady=(14, 8))
        self.canvas.bind("<Configure>", lambda e: self.redraw())
        for ev in ("<ButtonPress-1>", "<B1-Motion>", "<ButtonRelease-1>"):
            self.canvas.bind(ev, self.drag_event)

        # bottom bar
        bottom = tk.Frame(root, bg="#1e2126")
        bottom.pack(fill="x", padx=14, pady=(0, 14))
        self.scale = tk.Scale(
            bottom, from_=0, to=1, resolution=.01, orient="horizontal",
            command=self.seek, bg="#1e2126", fg="#d8dbe0",
            highlightthickness=0, showvalue=False)
        self.scale.pack(fill="x", padx=12, pady=(10, 2))
        row = tk.Frame(bottom, bg="#1e2126")
        row.pack(fill="x", padx=12, pady=(0, 10))
        self.status = tk.Label(row, text="Load a video to begin", bg="#1e2126", fg="#9da3ad", anchor="w")
        self.status.pack(side="left")
        self.dim = tk.Label(row, text="", bg="#1e2126", fg="#ffffff", anchor="e")
        self.dim.pack(side="right")

    def run(self, args):
        return subprocess.run(
            args, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW, text=True)

    def load(self):
        p = filedialog.askopenfilename(
            filetypes=[("Video files", "*.mp4 *.mov *.mkv *.avi *.webm *.m4v"),
                       ("All files",  "*.*")])
        if not p:
            return

        # Use ffprobe to get duration
        r = self.run([FFPROBE, "-v", "error",
                      "-show_entries", "format=duration",
                      "-of", "default=noprint_wrappers=1", p])
        self.duration = 1.0
        for line in r.stdout.splitlines():
            if line.startswith("duration="):
                try: self.duration = float(line.split("=",1)[1])
                except: pass

        self.video = p
        self.scale.configure(to=max(0.01, self.duration))
        self.scale.set(0)
        self.crop = [0.0, 0.0, 1.0, 1.0]

        # Grab frame 0 — this gives us the true display dimensions
        # (ffmpeg applies SAR automatically when outputting to image)
        self._grab_frame(0, discover=True)
        self.status.config(text=os.path.basename(p))

    def seek(self, v):
        if self.video:
            self._grab_frame(float(v))

    def _grab_frame(self, t, discover=False):
        """Extract one frame at time t into photo_path.
        If discover=True, read back the actual image dimensions to set src_w/src_h."""
        r = self.run([
            FFMPEG, "-y",
            "-ss", str(max(0.0, t)),
            "-i", self.video,
            "-frames:v", "1",
            # No scaling — extract at native display size.
            # ffmpeg auto-applies SAR when saving to PNG so what we get IS the display frame.
            "-vf", "scale=iw*sar:ih,setsar=1",
            self.photo_path])

        if r.returncode != 0 or not os.path.exists(self.photo_path):
            return

        try:
            img = tk.PhotoImage(file=self.photo_path)
        except Exception:
            return

        if discover:
            # These are the real display dimensions ffmpeg produced
            self.src_w = img.width()
            self.src_h = img.height()

        self.tkimg = img
        self.redraw()

    def redraw(self):
        self.canvas.delete("all")
        if not self.tkimg:
            return

        cw, ch = self.canvas.winfo_width(), self.canvas.winfo_height()
        iw, ih = self.tkimg.width(), self.tkimg.height()
        s  = min(cw / iw, ch / ih)
        w  = max(1, int(iw * s))
        h  = max(1, int(ih * s))
        x  = (cw - w) // 2
        y  = (ch - h) // 2

        self.canvas.create_image(x, y, image=self.tkimg, anchor="nw")
        self.display = (x, y, w, h)

        l, t, r, b = self.crop
        x1 = x + w*l;  y1 = y + h*t
        x2 = x + w*r;  y2 = y + h*b

        # dim overlay
        self.canvas.create_rectangle(x,  y,  x1, y+h, fill="#000000", stipple="gray25", outline="")
        self.canvas.create_rectangle(x2, y,  x+w,y+h, fill="#000000", stipple="gray25", outline="")
        self.canvas.create_rectangle(x1, y,  x2, y1,  fill="#000000", stipple="gray25", outline="")
        self.canvas.create_rectangle(x1, y2, x2, y+h, fill="#000000", stipple="gray25", outline="")

        # crop border
        self.canvas.create_rectangle(x1, y1, x2, y2, outline="#2f8cff", width=2)

        # edge handles
        for hx, hy in [(x1, (y1+y2)/2), (x2, (y1+y2)/2),
                       ((x1+x2)/2, y1), ((x1+x2)/2, y2)]:
            self.canvas.create_rectangle(hx-5, hy-18, hx+5, hy+18, fill="#2f8cff", outline="")

        if self.src_w:
            W = max(2, int(self.src_w * (r-l))); W -= W % 2
            H = max(2, int(self.src_h * (b-t))); H -= H % 2
            self.dim.config(text=f"CROP  {W} × {H}   |   SOURCE  {self.src_w} × {self.src_h}")

    def hit(self, x, y):
        if not self.display:
            return None
        X, Y, W, H = self.display
        l, t, r, b  = self.crop
        x1 = X + W*l;  y1 = Y + H*t
        x2 = X + W*r;  y2 = Y + H*b
        tol = 12
        if abs(x-x1) <= tol and y1-tol <= y <= y2+tol: return "l"
        if abs(x-x2) <= tol and y1-tol <= y <= y2+tol: return "r"
        if abs(y-y1) <= tol and x1-tol <= x <= x2+tol: return "t"
        if abs(y-y2) <= tol and x1-tol <= x <= x2+tol: return "b"
        return None

    def drag_event(self, e):
        if e.type == tk.EventType.ButtonPress:
            self.drag = self.hit(e.x, e.y)
        elif e.type == tk.EventType.Motion and self.drag and self.display:
            X, Y, W, H = self.display
            l, t, r, b  = self.crop
            nx = max(0.0, min(1.0, (e.x - X) / W))
            ny = max(0.0, min(1.0, (e.y - Y) / H))
            if   self.drag == "l": l = min(nx, r - 0.01)
            elif self.drag == "r": r = max(nx, l + 0.01)
            elif self.drag == "t": t = min(ny, b - 0.01)
            elif self.drag == "b": b = max(ny, t + 0.01)
            self.crop = [l, t, r, b]
            self.redraw()
        elif e.type == tk.EventType.ButtonRelease:
            self.drag = None

    def reset(self):
        if self.video:
            self.crop = [0.0, 0.0, 1.0, 1.0]
            self.redraw()

    def export(self):
        if not self.video:
            return

        l, t, r, b = self.crop

        # Pixel coords in display (SAR-corrected) space
        cx = int(round(self.src_w * l));       cx -= cx % 2
        cy = int(round(self.src_h * t));       cy -= cy % 2
        cw = int(round(self.src_w * (r - l))); cw -= cw % 2
        ch = int(round(self.src_h * (b - t))); ch -= ch % 2
        cw = max(2, cw); ch = max(2, ch)
        # clamp
        if cx + cw > self.src_w: cw = self.src_w - cx; cw -= cw % 2
        if cy + ch > self.src_h: ch = self.src_h - cy; ch -= ch % 2

        out = filedialog.asksaveasfilename(
            defaultextension=".mp4",
            filetypes=[("MP4 video", "*.mp4")],
            initialfile=os.path.splitext(os.path.basename(self.video))[0] + "_cropped.mp4")
        if not out:
            return

        self.status.config(text="Exporting…")
        self.root.update()

        # vf:
        #   scale=iw*sar:ih,setsar=1  — exactly what the preview uses; normalises pixel shape
        #   crop=w:h:x:y              — pixel-exact crop in that same normalised space
        vf = f"scale=iw*sar:ih,setsar=1,crop={cw}:{ch}:{cx}:{cy}"

        result = self.run([
            FFMPEG, "-y", "-i", self.video,
            "-vf", vf,
            "-c:v", "libx264", "-preset", "medium", "-crf", "18",
            "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart",
            out])

        if result.returncode == 0:
            self.status.config(text="Export complete: " + os.path.basename(out))
            messagebox.showinfo("Done", "Cropped video exported successfully.")
        else:
            self.status.config(text="Export failed")
            messagebox.showerror("Export Error", result.stderr[-2500:])


root = tk.Tk()
Cropper(root)
root.mainloop()
