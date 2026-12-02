"""Before/after review shots: a fixed close-up camera and a small, low-sample Cycles render to a file."""
import os
import time
import bpy
from mathutils import Vector

OUT = r'D:\study\projects\maasai-mara\models\renders\steps'


def place_review(target=(-7.2, 0.6, 0.7), offset=(1.2, -4.6, 1.5), lens=50, name='CAM_Review'):
    sc = bpy.context.scene
    cam = bpy.data.objects.get(name)
    if cam is None:
        cam = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        sc.collection.objects.link(cam)
    t = Vector(target)
    cam.location = t + Vector(offset)
    cam.rotation_euler = (t - cam.location).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens
    cam.data.dof.use_dof = False
    return cam


def side_by_side(names, out_name, gap=8):
    """Join renders/steps/<name>.png images left to right into renders/steps/<out_name>.jpg."""
    import numpy as np
    imgs = []
    for n in names:
        im = bpy.data.images.load(os.path.join(OUT, n + '.png'), check_existing=False)
        w, h = im.size
        px = np.empty(w * h * 4, dtype=np.float32)
        im.pixels.foreach_get(px)
        imgs.append(px.reshape(h, w, 4))
        bpy.data.images.remove(im)
    h = max(i.shape[0] for i in imgs)
    width = sum(i.shape[1] for i in imgs) + gap * (len(imgs) - 1)
    canvas = np.ones((h, width, 4), dtype=np.float32)
    x = 0
    for i in imgs:
        canvas[h - i.shape[0]:, x:x + i.shape[1]] = i
        x += i.shape[1] + gap
    out = bpy.data.images.new(out_name, width, h, alpha=False)
    out.pixels.foreach_set(canvas.ravel())
    path = os.path.join(OUT, out_name + '.jpg')
    out.filepath_raw = path
    out.file_format = 'JPEG'
    out.save()
    bpy.data.images.remove(out)
    return path


def shot(name, cam='CAM_Review', samples=32, res=(960, 540)):
    """Render one still through `cam` into renders/steps/<name>.png and restore every setting."""
    sc = bpy.context.scene
    r = sc.render
    keep = (sc.camera, r.resolution_x, r.resolution_y, r.resolution_percentage, sc.cycles.samples,
            r.filepath, r.image_settings.file_format, sc.cycles.use_denoising)
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name + '.png')
    try:
        sc.camera = bpy.data.objects[cam]
        r.resolution_x, r.resolution_y = res
        r.resolution_percentage = 100
        sc.cycles.samples = samples
        sc.cycles.use_denoising = True
        r.image_settings.file_format = 'PNG'
        r.filepath = path
        t0 = time.time()
        bpy.ops.render.render(write_still=True)
        return path, round(time.time() - t0, 1)
    finally:
        (sc.camera, r.resolution_x, r.resolution_y, r.resolution_percentage, sc.cycles.samples,
         r.filepath, r.image_settings.file_format, sc.cycles.use_denoising) = keep
