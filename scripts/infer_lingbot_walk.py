"""Run LingBot-Map v1 and save depth, calibration, trajectory and RGB for fusion."""

import argparse
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import torch
from lingbot_map.models.gct_stream import GCTStream
from lingbot_map.utils.pose_enc import pose_encoding_to_extri_intri
from PIL import Image


def extract_rgb(video, fps, image_size, work_dir):
    with TemporaryDirectory(dir=work_dir) as directory:
        subprocess.run(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(video),
             "-vf", f"fps={fps}", "-threads", "1", "-q:v", "2", f"{directory}/%06d.jpg"],
            check=True,
        )
        frames = []
        for path in sorted(Path(directory).glob("*.jpg")):
            with Image.open(path) as frame:
                size = [max(14, round(image_size * dim / max(frame.size) / 14) * 14)
                        for dim in frame.size]
                frames.append(np.asarray(frame.convert("RGB").resize(size, Image.Resampling.BICUBIC)))
    if len(frames) < 8:
        raise ValueError("LingBot-Map requires at least eight sampled frames")
    return np.stack(frames)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path)
    parser.add_argument("checkpoint", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fps", type=float, default=2)
    parser.add_argument("--image-size", type=int, default=336)
    args = parser.parse_args()

    rgb = extract_rgb(args.video, args.fps, args.image_size, args.output.parent)
    images = torch.from_numpy(rgb).permute(0, 3, 1, 2).contiguous().float().div_(255)
    print(f"{len(rgb)} frames, {rgb.shape[2]} × {rgb.shape[1]}, {torch.cuda.get_device_name()}", flush=True)
    model = GCTStream(
        img_size=518, enable_3d_rope=True, max_frame_num=max(1024, len(rgb)),
        kv_cache_sliding_window=24, use_sdpa=True,
    )
    checkpoint = torch.load(args.checkpoint, map_location="cpu", mmap=True, weights_only=True)
    model.load_state_dict(checkpoint.get("model", checkpoint))
    del checkpoint
    model.aggregator.half()
    model.cuda().eval()
    with torch.inference_mode(), torch.amp.autocast("cuda", dtype=torch.float16):
        result = model.inference_streaming(
            images, num_scale_frames=8, keyframe_interval=2, output_device=torch.device("cpu"),
        )
    poses, intrinsics = pose_encoding_to_extri_intri(result["pose_enc"].float(), images.shape[-2:])
    np.savez(
        args.output, rgb=rgb, poses=poses[0].numpy(), intrinsics=intrinsics[0].numpy(),
        depth=result["depth"][0, ..., 0].float().numpy(),
        confidence=result["depth_conf"][0].float().numpy(),
    )
    print(f"Saved {args.output}; peak allocated VRAM: {torch.cuda.max_memory_allocated() / 1e9:.2f} GB")


if __name__ == "__main__":
    main()
