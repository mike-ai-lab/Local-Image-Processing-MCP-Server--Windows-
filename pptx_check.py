import zipfile, sys

path = r'C:\Temp\tdc_final.pptx'
print('Opening:', path, flush=True)

with open(path, 'rb') as f:
    data = f.read()
    print('Read bytes:', len(data), flush=True)

import io
z = zipfile.ZipFile(io.BytesIO(data))
slides = [f for f in z.namelist() if f.startswith('ppt/slides/slide') and f.endswith('.xml') and 'Layout' not in f and 'Master' not in f]
print('Slides:', len(slides), flush=True)
