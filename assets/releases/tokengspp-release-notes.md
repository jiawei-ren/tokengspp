# Experimental 8-view demo and separate stitching method

**TokenGS++ represents scenes with a learned latent bottleneck before decoding 3D Gaussians.** Models for 2, 4, and 6 input views are described in the [model and evaluation guide](https://github.com/nv-tlabs/TokenGS/blob/main/release_2026.6.md) and available as [public model weights](https://huggingface.co/jiaweir/tokengs/tree/main/checkpoints_26.06).

This document preserves implementation details for a **separate experimental 8-view, 512 × 896 demo checkpoint** and the multi-chunk stitching method built on it. It is distinct from the evaluated 2-, 4-, and 6-view TokenGS++ checkpoints. The demo reconstructs larger scenes using 16 selected frames per chunk, with one shared frame between adjacent chunks.

The TokenGS++ benchmark values do not evaluate this experimental checkpoint or multi-chunk stitching. Scene-latent tuning is an optional refinement procedure; stitching is a separate method that assembles and jointly refines multiple chunks.

## Model and checkpoint

| Setting | 8-view demo model |
| --- | --- |
| Input resolution, height × width | 512 × 896 |
| Image encoder | 12 blocks, width 1024, 16 attention heads |
| Encoder readouts | Zero-based indices 5, 7, 9, 11 |
| Scene memory | 4096 latents, 12 bottleneck blocks |
| Gaussian decoder | 1 block, 4096 Gaussian tokens |
| Gaussians per token | 64 |
| Gaussians per chunk | 262,144 |
| Camera normalization | Mean input camera, pointmap target mean distance 1.0 |
| Training image loss | RGB MSE + 0.5 LPIPS |
| Training visibility loss weight | 1.0 |
| Inference preset | `stitch_tokengspp_8view` |

The source checkpoint is `ft8v_512_l2lpips_0506_010758/model.safetensors`:

- Size: **1,450,856,472 bytes**.
- SHA-256: `ccbf7b1d18f53ae71184413af4ddc31762dfb8254720d955559b1178c20dd3d8`.
- Public download link: **pending**. The TokenGS++ checkpoint collection does not substitute for this experimental checkpoint.

The command below uses `checkpoints/tokengspp_8v_512_l2lpips.safetensors` as a local filename for that checkpoint. Strict loading checks parameter names and shapes; it cannot establish a checkpoint's training view count or loss variant. Verify the checksum when reproducing the demo model.

## Input contract

Install TokenGS using the repository's Python 3.11/CUDA environment. The stitching command takes a NumPy `.npz` file containing already selected, temporally ordered input views:

| Array | Shape | Meaning |
| --- | --- | --- |
| `images_rgb` | `[V, 3, H, W]` | RGB values in `[0, 1]` |
| `c2ws` | `[V, 4, 4]` | OpenCV camera-to-world matrices in one common world frame |
| `intrinsics` | `[V, 4]` | `fx, fy, cx, cy` in pixels at the supplied image resolution |
| `depths` | `[V, 1, H, W]` | Axial camera z-depth in the same units as camera translation; zero for invalid depth |

Use float32 arrays and finite values. RGB and depth must share a resolution. Each chunk needs valid positive depth and a well-defined mean camera orientation. Camera conventions are x right, y down, z forward. Convert inverse depth, Euclidean ray distance, normalized intrinsics, or world-to-camera poses before creating the archive.

```python
import numpy as np

# These arrays come from your calibrated capture or pose/depth estimator.
np.savez_compressed(
    "scene.npz",
    images_rgb=images_rgb.astype(np.float32),
    c2ws=camera_to_world.astype(np.float32),
    intrinsics=intrinsics_fx_fy_cx_cy.astype(np.float32),
    depths=axial_depth.astype(np.float32),
)
```

The entry point covers unmasked static scenes. It does not run video decoding, ViPE, frame selection, Gradio, the demo viewer, semantic masking, or autoregressive tuning. Archives containing a `masks` array are rejected so masking is not silently ignored. The demo's optional masked-image objective is not part of this entry point.

## Run stitching

```bash
python -m tokengs.stitch \
    --input scene.npz \
    --resume checkpoints/tokengspp_8v_512_l2lpips.safetensors \
    --preset stitch_tokengspp_8view \
    --output results/scene \
    --chunk-size 16 --overlap 1 \
    --steps 50 --scene-lr 0.01 --opacity-lr 0.1 \
    --precision bf16
```

Supply at least `--chunk-size` views; use `--chunk-size 8` for an eight-view input. Every selected view contributes supervision once, including shared boundary frames. When the input count is exactly `C * chunk_size - (C - 1) * overlap`, the partition matches the demo. For other lengths, the last full chunk shifts left to include all remaining frames; this increases the final overlap without duplicating frames inside that chunk.

The encoder runs sequentially over chunks. Joint decoding and rendering still grow with the number of chunks and selected views. CUDA is required for rendering; lower the number of selected views/chunks if memory is insufficient. `--precision fp32` disables autocasting. `--steps 0` produces the direct-concatenation baseline with all opacity multipliers equal to one.

The default tuning image loss is `0.8 * L1 + 0.2 * L_SSIM`, where `L_SSIM = (1 - SSIM) / 2`, plus visibility regularization with weight 1. This differs from the checkpoint's training image loss. The default has no LPIPS, depth, normal, or opacity-sparsity loss. Depth supplies the per-chunk normalization.

## How stitching works

1. Compute a mean-camera frame and pointmap scale for each chunk, and build its normalized image/ray inputs.
2. Run the frozen encoder and bottleneck once per chunk to obtain scene latents.
3. Decode each chunk, multiply each Gaussian token's 64 opacities by one shared scalar, and transform the Gaussians into chunk zero's normalized frame.
4. Jointly optimize scene latents and opacity multipliers against all unique selected input views. Decoder keys and values are recomputed from the latents every step; network weights and Gaussian queries stay fixed.

Opacity multipliers start at one and are clamped to `[0, 1]` after every Adam step. They multiply activated Gaussian opacity; they are not logit offsets. Similarity transforms update Gaussian means, axis scales, and orientations while preserving color. These transforms are fixed during tuning because the input poses already share a world frame.

## Outputs and coordinate frame

- `stitched.ply`: viewer-compatible Gaussian splats in chunk zero's normalized frame. The existing PLY exporter filters opacity below `0.005`.
- `stitched.npz`: full Gaussian tensor before that filter, token opacity multipliers, chunk indices and transforms, and the anchor normalization.
- `metadata.json`: preset, checkpoint filename, image size, chunking, optimizer settings, loss history, and coordinate conventions.

To return an anchor-frame point to the supplied world frame:

```python
x_world = anchor_to_world[:3, :3] @ (x_anchor / anchor_scale) + anchor_to_world[:3, 3]
```

Gaussian axis scales must likewise be divided by `anchor_scale`, and orientations rotated by `anchor_to_world[:3, :3]`.

## Release status

The source implementation and inference preset are prepared locally for review. Validation on October 14, 2026:

- The local test suite passed **27 tests**, with one CUDA-only renderer test skipped on the local machine. The tests cover similarity transforms, token opacity gradients, chunk coverage, normalization, frozen model weights, joint updates, and the current visibility-loss contract.
- An isolated H100 run loaded all **595 checkpoint tensors** strictly and exercised the real encoder, decoder, CUDA renderer, and joint optimizer in BF16. It used three synthetic 512 × 896 views, two chunks of two views with one shared view, and two Adam steps. Scene-latent and opacity gradients were finite and nonzero; all 524,288 output Gaussians were finite, and model weights remained frozen.

This synthetic run checks execution and gradients, not reconstruction quality or throughput. A later diagnostic identified undefined projected-center values for culled Gaussians in the installed renderer, which can affect the auxiliary visibility penalty. The matched tuning diagnostics therefore disable that penalty equally in both conditions; the earlier smoke test does not establish numerical validity of the visibility regularizer. Validation with the default 16-view chunks and 50 tuning steps, the public experimental-checkpoint distribution link, the 8-view benchmark, and quantitative stitching/overlap comparisons remain pending. The reported TokenGS++ metrics describe the evaluated 2-, 4-, and 6-view models. No benchmark results are inferred from cached demo examples.
