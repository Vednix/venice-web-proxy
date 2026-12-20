---
name: venice
description: Generate or edit images with the free venice.ai models through a Venice Web Proxy, list its image and text models, or send an explicit Venice text request. Use when the user asks to use Venice or Venice Web for a picture or a model.
---

# Venice Web

Run [scripts/venice_image.py](scripts/venice_image.py) (Python 3.9+, standard library only; resolve the path from this skill's folder). It talks to the user's [Venice Web Proxy](https://github.com/Vednix/venice-web-proxy) directly.

Answer in the conversation's language; keep commands, flags, URLs, model ids and status codes literal.

## First use

If the script says the proxy is not configured, ask for the proxy's address (IP or hostname and port) and whether it needs an API key, then run `configure --url <proxy-url> --auth none` or `--auth bearer`. Use an address the user already gave. Keys never go into the chat or into tool arguments: the user sets `VENICE_PROXY_API_KEY` or saves it with `configure --save-key` in their own terminal ([setup](references/setup.md)). `VENICE_PROXY_URL` in the environment replaces the saved configuration. Run `models` once to check the connection.

## Pictures

1. **Pick the model.** Use the one the user names (`--model`); otherwise the proxy's default. `models --operation generation` (or `edit`) lists the models of the active route with the settings each takes (`--model <id>` for one). Send only settings the chosen model lists; a 400 for a setting means it is not supported there. Details: [image reference](references/studio.md).
2. **Run it.**
   - Generate: `generate --prompt "<prompt>"` with optional `--n 1-4`, `--size WxH` or `--aspect-ratio`, `--seed`, `--negative-prompt` and the other flags in `generate --help`.
   - Edit: `edit --image <path> --prompt "<the change>"` (PNG, JPEG, WebP or GIF; the whole picture is redrawn, a small change can still alter the rest).
   - Pictures go to `./generated-images/` (time and model in the name) unless `--output <file or folder>` says otherwise; save them in the project or where the user asked.
3. **Show it in the chat.** The script prints each saved path (with its seed), then one Markdown image line per picture. When a `view_image` tool is available, call it on every saved path, so the picture appears in the conversation and you can check it. Then put the Markdown lines in your reply, exactly as printed, with one sentence on what you made (model, seed). Do not describe a picture you have not looked at.
4. **Check it.** Look at the framing and the details that were asked for. If something is off, say so and offer a retry (another seed, a clearer prompt).

**Refusals.** `Venice refused or failed this picture (HTTP 400, content_policy_violation)` means Venice did not draw it: its filter refused the prompt, or the generation failed (an older proxy returns a black picture with HTTP 200 instead). Retry the same request once if a passing failure is plausible, then tell the user, naming the model. Never reword a prompt to slip past Venice's filter.

**Adult content.** For requests that are allowed and clearly about adults, choose a model whose live entry says `nsfw: true`; `safe_mode` (Studio generation only) blurs adult output unless `--safe-mode off`. `nsfw: false` describes training, not a filter.

**Comparisons.** When the user asks to compare models, run the same prompt and aspect ratio on every generation model the live catalogue lists for the task (and on Codex's own image generation if the user includes it), one file per model, and report each model's result, seed and any failure.

Report Venice errors as they are. Use another provider only when the user says so.

## Text models and health

- `health` (proxy health), `text-models` (its text models), `chat --model <id> --prompt "<text>"` (one non-streaming request), `usage` (pictures generated and edited today, the daily limits when set, what is left and when it resets; chat is unlimited). Use exact ids from the list: `deepseek-v4-1-flash-uncensored` and `deepseek-v4-1-flash-1214` are different models.
- Through [OpenCodex](https://github.com/lidge-jun/opencodex) in front of the proxy, the Codex model picker can list the Venice text models; use the ids that gateway exposes. Where it maps Codex reasoning effort to Venice reasoning (low off, medium adaptive, high on), a tool-heavy task that hits Venice tool-name errors may go better on low effort, if the user agrees.
