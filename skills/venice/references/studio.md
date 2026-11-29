# Venice image models

Use `models --operation generation` or `models --operation edit` to read the active route, default model, `nsfw` flag, and accepted controls with their limits and defaults. Add `--model <id>` to narrow the result. The tables below were checked on 2026-11-29 and can go out of date; the live catalogue wins. See the [Venice Web Proxy image documentation](https://github.com/Vednix/venice-web-proxy/blob/main/docs/IMAGES.md).

## Generation routes

- **Studio** is the default route for `/v1/images/generations` and exposes the model-specific settings below.
- **Agent** generation is enabled by the proxy operator with `VENICE_WEB_IMAGE_ROUTE=agent`. The documented catalog contains `z-image-turbo`, `chroma`, and `wai-illu`, with only `prompt`, `n`, `size`, and `response_format` exposed.
- Use exact Venice model IDs to test a specific model. The proxy maps OpenAI names such as `gpt-image-1` and `dall-e-3` to its default Venice model.

## Studio models

| Model ID | `nsfw` | Prompt limit | Negative prompt | Steps | CFG range and default | Notes |
|---|---|---:|---|---|---|---|
| `z-image-turbo` | No | 7,500 | No | Fixed at 8 | — | Default for generation |
| `chroma` | Yes | 7,500 | No | Fixed at 10 | — | Output observed at 1.5× each requested dimension |
| `wai-illu` | Yes | 1,500 | Yes | 1–30, default 25 | 0–10, default 5 | Anime |
| `krea-2-turbo` | Yes | 5,000 | No | Fixed at 8 | — | `1K` and `2K` size presets |
| `stable-diffusion-3.5-rev2` | No | 1,500 | Yes | 1–30, default 25 | 0–20, default 3.5 | General generation with sampling controls |
| `lustify-sdxl` | Yes | 1,500 | Yes | 1–50, default 20 | 0–10, default 5 | Adjustable sampling |
| `lustify-v8` | Yes | 1,500 | Yes | 1–50, default 30 | 1.5–10, default 3.5 | Output observed at 1.5× each requested dimension |

The `nsfw` flag describes model capability as advertised by the catalog. For Studio generation, `safe_mode` defaults to `true` and can blur adult output. Check the requested operation and model in the live catalog.

| Setting | Script option | Notes |
|---|---|---|
| Seed | `--seed` | Integer from 0 to 999,999,999. Reuse the returned seed with the same model and settings for a repeat run. WAI and Lustify SDXL can still vary. |
| Negative prompt | `--negative-prompt` | Up to 1,500 characters on the models marked Yes above. |
| Size or aspect ratio | `--size` or `--aspect-ratio` | Choose one. Studio generally rounds dimensions and scales them to at most 1,344 pixels per side and 1.5 megapixels. Check the dimensions of the saved output. |
| Krea resolution | `--resolution 1K` or `--resolution 2K` | Pair with `--aspect-ratio`. The model's preset determines the output size. |
| Sampling | `--steps`, `--cfg-scale` | Omit both on fixed-step models. |
| Style and watermark | `--style-preset`, `--watermark hide` or `--watermark show` | Use a Venice Studio preset name, such as `Cinematic`. The default hides the Venice watermark. |
| Format and metadata | `--output-format png` or `webp`, `--embed-exif` | Defaults to PNG with EXIF off. |

## Editing

`/v1/images/edits` uses the agent route regardless of the generation route. The documented edit models are `firered-image-edit` (default, `nsfw: false`) and `qwen-edit-uncensored` (`nsfw: true`). Both have a 1,500-character prompt limit on the checked deployment. Use `edit --image <local-path>` with PNG, JPEG, WebP, or GIF and describe the change in the prompt. The proxy accepts file uploads or base64 data URLs. Remote image URLs, masks, and Studio generation controls are unavailable for edits.

## Model comparisons

Keep the prompt and aspect ratio consistent where possible. Use only the options each model advertises. For a fair baseline, omit model-specific settings from the shared request. Save each result under its own model name and record the returned seed and actual dimensions when available.

In a Studio comparison requesting 1024 × 1024, `chroma` and `lustify-v8` returned 1536 × 1536 and the other five models returned 1024 × 1024. Check framing and prompt adherence separately from dimensions. One Krea result emphasized an enlarged detail despite a full-body request. For a comparison, record a framing mismatch for that output.

## Troubleshooting

- **HTTP 400 for an option.** An unsupported option can fail the request. A shared negative prompt caused this during the comparison. Check the live model entry and omit the unsupported option if it was optional. If the user explicitly required the option or selected the model, explain the incompatibility.
- **HTTP 400 `content_policy_violation`, or HTTP 200 with a fully black image on an older proxy.** Venice refused the prompt or the generation failed; the proxy now turns a black or flagged picture into this error. A short ordinary prompt on the same model and route tells a general failure from a prompt-specific refusal. Retry once if a transient failure is plausible, then report the affected model and route to the user. Do not reword the prompt to get past the filter.
