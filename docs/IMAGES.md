# Image generation and editing

The proxy also answers OpenAI's image routes with the free web image models:

```sh
# generate (default model z-image-turbo; size and n are optional)
curl -s 127.0.0.1:3456/v1/images/generations -H 'content-type: application/json' \
  -d '{"prompt":"a red bicycle against a blue wall","size":"1024x1024"}' \
  | python3 -c 'import sys,json,base64; open("out.png","wb").write(base64.b64decode(json.load(sys.stdin)["data"][0]["b64_json"]))'

# edit (multipart, like the OpenAI SDK sends it)
curl -s 127.0.0.1:3456/v1/images/edits -F image=@photo.png -F 'prompt=make the sky stormy'
```

**In Open WebUI**: Admin Panel → Settings → Images, image generation on, engine *OpenAI*, the proxy's base URL (`http://<proxy>:3456/v1`) and key, and a model such as `z-image-turbo`. Pictures then appear in the chat. Any app that speaks OpenAI's image API is set up the same way.

**In OpenCode and Codex** the pictures come through MCP tools: `generate_image`, `edit_image`, `list_image_models` and `image_usage` (`src/mcp-images.mjs`, no dependencies). The agent asks for a picture and gets back the path of the saved file (in `generated-images/` of the folder the app runs in, or `output_dir`). A refused or black picture comes back as an error the agent can read ("Venice refused or failed this picture").

- OpenCode: the OpenCode sync (installer, *Show how to connect your apps*, `--connect`, or `node src/sync.mjs`) adds the local MCP server `venice-images`, pointed at the same proxy and key as the `venice-web` provider. Restart OpenCode; `opencode mcp list` shows it. `node src/sync.mjs --no-images` (or `VENICE_WEB_MCP=off`) leaves it out; `"enabled": false` in its `opencode.json` entry turns it off and later syncs keep that.
- Codex, the simple way: the skill in [`skills/venice`](../skills/venice) (copy it into `~/.codex/skills`; Python 3.9+, nothing to install). Ask Codex to "use Venice" and it generates or edits the picture, saves it in the project and shows it in the chat; Codex's own image generation stays the default otherwise. [skills/venice/references/setup.md](../skills/venice/references/setup.md) explains the one-time setup.
- Codex with MCP: `node src/mcp-images.mjs --codex-config` prints the `[mcp_servers.venice-images]` section for `~/.codex/config.toml` with this computer's paths (set `VENICE_WEB_MCP_BASE_URL` / `VENICE_WEB_MCP_API_KEY` first for a proxy on another computer). It sets `tool_timeout_sec = 300`: a picture takes from a few seconds to a minute or two.
- The MCP server runs on the computer of the app, and needs this repository there (the installer, or `--connect`, puts it there). Generation takes a while; an app with a short tool timeout may give up first.

| | models |
| --- | --- |
| generate | `z-image-turbo` (default), `chroma`, `wai-illu` (anime), `stable-diffusion-3.5-rev2`, `lustify-sdxl`, `lustify-v8` |
| edit | `firered-image-edit` (default), `qwen-edit-uncensored` |

The Pro account test on 2026-12-25 returned a PNG from all six Studio generators and both editors. With `512x512` requested, Chroma and Lustify v8 returned `768x768` and the other four returned `512x512`. Both edits returned `1288x808` from the same `320x200` synthetic PNG. FireRed had returned HTTP 429 in the earlier Free-account test. These were availability and output-size checks, not image-quality or maximum-size tests.

Generation goes through the web app's Studio route, which takes the model and its settings directly. Extra fields on `/v1/images/generations`, all optional:

| field | what it does |
| --- | --- |
| `seed` | fixed seed (0 to 999999999); with `n` > 1 the pictures get `seed`, `seed+1`, … The seed used comes back on each `data[]` item |
| `negative_prompt` | what to keep out of the picture (`wai-illu`, `stable-diffusion-3.5-rev2`, `lustify-*`) |
| `aspect_ratio` | `1:1`, `5:4`, `4:3`, `3:2`, `16:9`, `21:9`, `4:5`, `3:4`, `2:3`, `9:16`, `9:21`; instead of `size` |
| `steps` | sampling steps, up to the model's maximum (30 for `wai-illu`/SD35, 50 for `lustify-*`); `z-image-turbo` and `chroma` run a fixed number and refuse it |
| `cfg_scale` | prompt adherence, for the models that have it (`wai-illu`, SD35, Lustify) |
| `style_preset` | a style name from the web app's style list, e.g. `Cinematic` |
| `hide_watermark` | `true` by default |
| `safe_mode` | Venice's mature filter, `true` by default (adult content is blurred); `false` turns it off. Generation only: edits have no such setting |
| `output_format` | `png` (default) or `webp` |
| `embed_exif` | `false` by default |

A setting the model does not take is answered with a 400 instead of being dropped (Venice itself ignores it silently).

**Daily usage.** Venice applies account-level limits to chat, generation and edits. `GET /v1/usage` (behind the API key like every route) reports the proxy's own picture counts in the current usage day, the local daily limits when configured, and the account's separate `venice_limits` snapshot when available:

```json
{"object":"usage","period":"day","day":"2026-12-02","resets_at":"2026-12-03T00:00:00.000Z","resets_in_seconds":48000,
 "chat":{"limited":false},
 "images":{"used":12,"limit":null,"remaining":null,"limit_reached":false},
 "edits":{"used":3,"limit":null,"remaining":null,"limit_reached":false},
 "venice":null,"counted_by":"this proxy (pictures made elsewhere on the same account are not included)"}
```

- The count includes pictures Venice made and the proxy then left out as refused or black: they were made on the account all the same.
- Venice does not publish the limits, so they are unknown (`null`) until you set `VENICE_WEB_IMAGE_DAILY_LIMIT` / `VENICE_WEB_EDIT_DAILY_LIMIT` to your plan's numbers; `remaining` and `limit_reached` follow from them. The day starts at `VENICE_WEB_USAGE_RESET` (`HH:MM`, UTC, default `00:00`).
- When Venice answers an image request with HTTP 429, that kind is marked `limit_reached` with Venice's message until the reset, whatever the settings say. Any `x-ratelimit-*` headers Venice sends are kept under `venice`.
- The count is saved in `usage.json` in the settings folder, so a restart keeps it. Pictures made in the browser, or by another proxy signed in to the same account, are not counted.
- Each image answer carries `x-usage-used` and `x-usage-reset` (and `x-usage-limit`, `x-usage-remaining` when the limit is set) for the kind it used.
- For agents: the MCP tool `image_usage`, and `usage` in the Codex skill (`python scripts/venice_image.py usage`). Codex and OpenCodex have no place to show a custom provider's quota, so the agent asks for it through one of these.

**Discovering the models.** `GET /v1/images/models` lists this instance's image models, generation and edit apart, each with its id, name, whether it is the default, `nsfw`, and the controls it really takes on the active route, with defaults, limits and options. It is built from the same tables and constants the validation uses, so whatever it lists is accepted. With `VENICE_WEB_IMAGE_ROUTE=agent` it lists only the agent's models and the agent's controls (`prompt`, `n`, `size`, `response_format`). `/v1/models` stays the chat model list.

```sh
curl -s 127.0.0.1:3456/v1/images/models | python3 -m json.tool | head -40
```

What each model takes, measured one setting at a time against the same seed (2026-11-25):

| model | NSFW | seed | steps | negative_prompt | cfg_scale | style_preset | watermark | webp | prompt limit | notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `z-image-turbo` | no | yes | no | no | no | yes | yes | yes | 7500 | |
| `chroma` | yes | yes | no | no | no | yes | yes | yes | 7500 | output 1.5x the size asked for |
| `wai-illu` | yes (anime) | yes | yes | yes | yes | yes | yes | yes | 1500 | |
| `stable-diffusion-3.5-rev2` | no | yes | yes | yes | yes | yes | yes | yes | 1500 | |
| `lustify-sdxl` | yes | yes | yes | yes | yes | yes | yes | yes | 1500 | |
| `lustify-v8` | yes | yes | yes | yes | yes | yes | yes | yes | 1500 | output 1.5x the size asked for |

**NSFW** is what Venice's catalogue says (`apiUncensored`, and for generation `trainedOnAdultContent`, read 2026-11-26). For edits, `qwen-edit-uncensored` is uncensored and `firered-image-edit` is not. On the Studio route adult pictures come back blurred unless the request sends `safe_mode: false`. The flag describes what a model was trained for and whether Venice runs it uncensored; it is not a content filter: `nsfw: false` does not mean a model never draws nudity, and the `nsfw: true` models handle ordinary prompts too.

The same seed gives the same picture (byte for byte on most models; `wai-illu` and `lustify-sdxl` vary slightly from run to run). `VENICE_WEB_IMAGE_ROUTE=agent` switches back to Venice's agent route (only `z-image-turbo`, `chroma`, `wai-illu`, and none of the settings above).

- The prompt is used as written.
- Sizes from 256 to 2048 per side are accepted, rounded to the model's step (8 or 16 pixels) and scaled down to Venice's limit of 1344 per side and 1.5 MP. The size reported back is the picture's own.
- `n` up to 4 runs that many generations in parallel.
- Edits take PNG, JPEG, WebP or GIF as a file or a base64 data URL; image URLs are not downloaded. `mask` is not supported: describe the change in the prompt. Edits still go through the agent route, so the settings above do not apply to them.
- `response_format: "url"` returns a `data:` URL, because the proxy stores nothing.
- **Black pictures become an error.** Venice answers a refused or failed generation with HTTP 200 and a plain black picture, and marks pictures with `is_blurred`, `is_content_violation` and `is_adult_model_content_violation` (Studio: `x-venice-*` response headers; agent route: fields in the stream), not always consistently. The proxy writes the flags to its log (`Venice flagged an image`) and looks at the pixels itself (PNG, the default format). A picture flagged `is_content_violation`, or all black, is left out of the answer; when no picture is left the client gets HTTP 400 with `code: "content_policy_violation"` and a message saying Venice did not draw it, so an agent knows at once instead of studying a black picture. Blurred pictures (`safe_mode` on) are returned as they are. `VENICE_WEB_IMAGE_KEEP_REFUSED=1` returns every picture as it came. WebP pictures are not looked at, only their flags.
- Edits redraw the picture: `firered-image-edit` and `qwen-edit-uncensored` were seen to repaint the whole image for a small change ("add a bow"), even with the same seed. Do not count on a minimal edit.
- OpenAI model names (`dall-e-3`, `gpt-image-1`) get the default model.
