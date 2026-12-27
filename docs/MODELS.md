# Models

What each free web model really does through this proxy. The first measurements were on 2026-11-25/26; context was checked again across the catalogue on 2026-12-20 and the catalogue itself re-read on 2026-12-25. The README has the short version.

The default catalogue is built around models included in the web subscription. `z-ai-glm-5-3-flash` and `deepseek-v4-1-flash-1214` are historical exceptions: the catalogue marks them as credit-billed, although the Pro picker was previously seen without a pay-per-use price. `deepseek-v4-1-flash-1214-unrestricted` is a normal Pro-only model: the web catalogue flagged it `usesCredits: true` on 2026-12-26 and `false` again on 2026-12-27 (the `pricing` block there is the API price, not a web charge). It is never selected by default.

| Family | Model ids |
| --- | --- |
| DeepSeek | `deepseek-v4-1-flash-uncensored`, `deepseek-v4-1-flash-1214`, `deepseek-v4-1-flash-1214-classic`, `deepseek-v4-1-flash-1214-unrestricted`, `deepseek-ai-DeepSeek-V3.2` |
| Qwen | `qwen-3-8-27b`, `qwen3-6-27b`, `qwen3-5-35b-a3b`, `qwen3-coder-480b-a35b-instruct-turbo`, `qwen3-vl-235b-a22b` |
| GLM | `z-ai-glm-5-3-flash`, `z-ai-glm-5-3-flash-classic`, `zai-org-glm-5.2`, `zai-org-glm-4.7-app`, `olafangensan-glm-4.7-flash-heretic` |
| NVIDIA | `nvidia-nemotron-3-5-lightning-30b-a3b` |
| Gemma | `google-gemma-4-31b-it`, `google-gemma-4-26b-a4b-it` |
| Venice | `venice-uncensored-1-2`, `venice-uncensored-role-play` |
| Aion | `aion-labs-aion-3-0`, `aion-labs-aion-3-0-mini` |
| TEE / E2EE hosted | `e2ee-qwen3-6-35b-a3b`, `e2ee-gemma-4-26b-a4b-uncensored-p`, `e2ee-qwen-2-5-7b-p`, `e2ee-qwen3-vl-30b-a3b-p` |

## Which model to pick

Picked by what was measured through this proxy (2026-11-25/26; context limits measured again 2026-12-20): the context each model really reads, whether it reads images itself, and how it did with tool calls. This is not a quality benchmark; try two or three on your own work.

| Use | Model | Context it really reads | Output | Reasoning | Images | Route |
| --- | --- | --- | --- | --- | --- | --- |
| Long coding sessions (best overall) | `deepseek-v4-1-flash-1214` (DeepSeek V4.1 Flash 1214) | 580k configured (inherited from 1017; 1214 read 640k whole in the marker test) | 131k | yes | yes | agent |
| Long sessions, the largest context | `z-ai-glm-5-3-flash` (GLM 5.3 Flash) | ~640k | 131k | yes | yes | agent |
| Default, fewest refusals | `deepseek-v4-1-flash-uncensored` | [300k configured; 290k read without compaction in the marker test](#deepseek-uncensored-context-and-repeated-lookups) | 131k | yes | yes | agent |
| Large context with `temperature` / `max_tokens` | `zai-org-glm-5.2` (GLM 5.2) | ~600k (640k read, 680k cut) | 131k | yes | no | classic |
| DeepSeek 1214 / GLM 5.3 Flash with `temperature` / `max_tokens`, faster first token | `deepseek-v4-1-flash-1214-classic`, `z-ai-glm-5-3-flash-classic` | ~600k / ~640k | 131k | yes | yes | classic |
| Medium sessions with images | `qwen-3-8-27b` (Qwen 3.8 27B) | ~140k | 65k | yes | yes | classic |
| Short coding tasks | `qwen3-coder-480b-a35b-instruct-turbo` (Qwen 3 Coder 480B) | ~40k | 65k | no | no | classic |
| Reading screenshots and pictures | `qwen3-vl-235b-a22b` (Qwen3 VL 235B) | ~40k | 16k | no | yes | classic |
| Titles and summaries (`small_model`) | `qwen3-5-35b-a3b` (Qwen 3.5 35B) | ~40k | 16k | yes | yes | classic |

All text model ids take tool calls and documents (PDF, .md, office files). The three agent-route models passed 27/27 tool-call checks; the classic-route models passed the basic checks, but the stress suite has not been run on them yet. Less suited for OpenCode: the Aion models (they sometimes answer with nothing, the proxy retries), the small-context TEE models (`e2ee-qwen3-6-35b-a3b` and `e2ee-qwen-2-5-7b-p` ~20k, `e2ee-qwen3-vl-30b-a3b-p` ~12k) and `venice-uncensored-role-play` (4k output). Every other model reads about 40k tokens; the table in [docs/PROTOCOL.md §2d](PROTOCOL.md) lists them all.

**Catalogue update, 2026-12-20.** Venice replaced DeepSeek V4.1 Flash 1017 (`deepseek-v4-1-flash`) with **DeepSeek V4.1 Flash 1214** (`deepseek-v4-1-flash-1214`, free on Pro in both web pickers), dropped Nemotron 3 Nano 30B and Gemma 4 Uncensored, and added the free **Nemotron 3.5 Lightning 30B**. The old ids still work: the proxy answers them with the successor (`deepseek-v4-1-flash` → 1214, the Nemotron Nano → Nemotron 3.5 Lightning, Gemma 4 Uncensored → the TEE `e2ee-gemma-4-26b-a4b-uncensored-p`), and the OpenCode sync moves configs over. Measured the same day: on the classic route 1214 reads 640k tokens whole and no longer refuses past ~40k (that was 1017), and on the agent route Venice runs 1214 under the old id `deepseek-v4-1-flash`, which the proxy now sends there (asked for as `deepseek-v4-1-flash-1214`, the agent answered with Uncensored). Image and edit models did not change.

**Both routes for DeepSeek 1214 and GLM 5.3 Flash.** `deepseek-v4-1-flash-1214` and `z-ai-glm-5-3-flash` use the agent route; `deepseek-v4-1-flash-1214-classic` and `z-ai-glm-5-3-flash-classic` are the same models on the classic route. On 2026-12-20 Venice refused classic-route prompts past about 40k tokens for DeepSeek 1017 (HTTP 413 `userPromptTooLong`); its successor 1214 reads 640k tokens whole there and GLM 5.3 Flash 680k, so the classic variants carry ~600k / ~640k windows. They stop a response after 15 minutes, but honour `temperature`, `top_p` and `max_tokens`, skip Venice's ~3k-token hidden agent prompt and answer the first token faster (0.6-0.8 s instead of 0.9-1.3 s). DeepSeek 1017 refused a little more on the classic route in testing. DeepSeek Uncensored has no classic variant: the classic route reads only ~36k tokens of it.

**Free and Pro models.** Read from Venice's catalogue on 2026-12-20: on a free account only `deepseek-v4-1-flash-uncensored`, `olafangensan-glm-4.7-flash-heretic`, `qwen3-coder-480b-a35b-instruct-turbo`, `venice-uncensored-1-2` and `nvidia-nemotron-3-5-lightning-30b-a3b` are free, plus `z-image-turbo` and both edit models; every other model needs Pro (`pro_only: true` in `/v1/models`). `GET /v1/usage` and the doctor show the account's plan.

**Catalogue update, 2026-12-25.** Nemotron 3 Ultra disappeared (its old ID now points to Nemotron 3.5 Lightning), and `krea-2-turbo` left the proxy's free image catalogue after Venice marked it `usesCredits: true`. The Pro-only `e2ee-qwen3-8-27b` returned to the web catalogue (262144 context, 8192 output, vision), but its proxy alias stays in place until the original upstream ID can be retested. Venice advertises vision for `venice-uncensored-role-play`; a Pro test confirmed it described the image with its own serving ID, and the proxy now advertises image input for it.

**Unrestricted names, distinct IDs.** The web picker calls the older `deepseek-v4-1-flash-uncensored` DeepSeek V4.1 Flash Unrestricted. The newer `deepseek-v4-1-flash-1214-unrestricted` is a different model from both that older edition and the regular `deepseek-v4-1-flash-1214`. The proxy leaves the existing IDs and aliases intact. The new ID runs on the agent route like DeepSeek 1214; forced onto the classic route it reads only about 38k tokens. No opt-in is needed: the web catalogue flagged it credit-billed on 2026-12-26 and free (`usesCredits: false`) again on 2026-12-27. Run the sync command after updating to refresh an existing OpenCode config.

**Which route a model uses.** Venice has two chat routes. The agent route (the web app's agentic chat) really runs only `deepseek-v4-1-flash-uncensored`, `deepseek-v4-1-flash-1214`, `z-ai-glm-5-3-flash` and `deepseek-v4-1-flash-1214-unrestricted` (its ID is in the web app's agent model options, and the finished message named it as the serving model, checked 2026-12-26); asked for any other model it quietly answers with DeepSeek V4.1 Flash Uncensored. Every other model therefore goes through the classic route (the web app's ordinary chat), which serves the model you picked. The proxy logs a warning whenever Venice says it answered with a different model. `VENICE_WEB_CHAT_ROUTE=agent` or `classic` forces one route for all models. Measurements: [docs/PROTOCOL.md §2d](PROTOCOL.md).

### DeepSeek Uncensored: context and repeated lookups

The **agent route advertises 300,000 tokens** to clients. Venice lists 524,288 for the underlying model. The proxy's OpenCode sync reserves up to 60,000 for output within that 300,000 window. A separate gateway may specify a different output allowance. Forcing the classic route sets the window to **35,000** (about 36,000 read in testing).

In the [historical agent marker test](PROTOCOL.md#2d-two-chat-routes-agent-and-classic), the full prompt survived at ~290k without compaction. At ~300k Venice reported compaction but still read the prompt; from ~350k it saw only a summary. Those figures describe the test text. The corresponding Venice estimates were ~389k, ~402k and ~469k. Today's tool requests count the converted history, instructions and tool schemas at about 3.2 characters per token, plus message overhead and attachments. Do not compare the old marker counts directly to current `usage.prompt_tokens`.

**When the agent keeps checking the same fact**, compact the conversation in the client and retain the facts already established and the remaining task. Repetition can start well below the window. There is no measured universal cutoff for reliable tool use. In one long session, repeated checks occurred at 155k–169k under the earlier counter, with no compaction recorded on the accepted responses. That observation alone cannot establish the cause.

The proxy now flags repeated tool results, reminds the model of the task and gives it one chance to reconsider a batch of repeated calls before sending it to the client. An intentional repeat can still run. In `usage.venice_web`, compare `repeated_result`, `repeat_recheck` and `repeat_redirected` with `first_attempt_loop` (a native Venice call) and `compaction_detected` (a Venice summary event). These measure different events. See [how retries work](PROTOCOL.md#47-deciding-whether-a-turn-may-end).

### What that means for each model

- **Context.** Most classic models are configured around 40k tokens; `qwen-3-8-27b` is set to 140k, some TEE models to 20k or 12k, and GLM 5.2 to 600k (the marker survived at 640k but not 680k). Classic may drop the start of a long prompt or return 413. The agent route can **compact** internally without returning an error. Its configured windows are 300k for DeepSeek Uncensored, 580k for DeepSeek 1214 and 1214 Unrestricted, and 640k for GLM 5.3 Flash. Forced onto the classic route, 1214 Unrestricted reads about 38k tokens (both markers at 38054, the opening marker gone at 40054), so its classic window is 38000. The sync publishes these windows to OpenCode. The marker tests and configured windows are not guarantees for long tool sessions: tool schemas and converted history also consume context. The proxy logs compaction and reports it in `usage.venice_web.compaction_detected` for emulated tool requests. See [the context measurements and method](PROTOCOL.md#2d-two-chat-routes-agent-and-classic).
- **Output.** The agent-route models (DeepSeek Uncensored, 1214, 1214 Unrestricted and GLM 5.3 Flash) list a ceiling of 131072 tokens. In historical Pro tests DeepSeek Uncensored exceeded that on the agent route; that result does not establish the Free limit. OpenCode gets the configured ceiling, capped at a fifth of the context window.
- **Images.** See the vision column below for the models the proxy advertises with `image` input. Venice can substitute another model for unsupported images; verify `usage.venice_web.served_model` if the selected model matters.
- **Documents.** Every model takes PDFs and the other document types. On the classic route the proxy sends the document's text (Venice extracts it from the PDF first).
- **Sampling.** `temperature`, `top_p` and `max_tokens` work on classic-route models; the agent route ignores them.
### Proxy model catalogue by account

The table describes the proxy configuration and the minimum account plan it uses for each row. **Proxy window** is the size advertised to clients for compaction, based on earlier measurements (including the Pro-account tests on 2026-12-20). **Output ceiling** is the configured catalogue value. **Vision** and **reasoning** are the capabilities the proxy advertises. These values are not measurements of the Free account, and even the same served model may have different limits or capabilities on Free and Pro.

The proxy rechecks the plan at the end of a confirmed paid period, or every five minutes while Free, in a payment grace period or unknown. With a confirmed Free account, it lists the **Free** rows and refuses Pro-only requests with `403 pro_only_model` before sending them to Venice. The two Pro picker exceptions (`deepseek-v4-1-flash-1214`, `z-ai-glm-5-3-flash`) are based on the 2026-12-20 Pro picker; the other entries use the catalogue's `proOnly` flag.

| Model | Proxy route | Proxy window (tokens) | Output ceiling (tokens) | Vision | Reasoning | Minimum plan |
| --- | --- | --- | --- | --- | --- | --- |
| `deepseek-v4-1-flash-uncensored` | agent | 300000 | 131072 | yes | yes | Free |
| `deepseek-v4-1-flash-1214` | agent | 580000 | 131072 | yes | yes | Pro |
| `deepseek-v4-1-flash-1214-unrestricted` | agent | 580000 | 131072 | yes | yes | Pro |
| `qwen-3-8-27b` | classic | 140000 | 65536 | yes | yes | Pro |
| `qwen3-6-27b` | classic | 40000 | 65536 | yes | yes | Pro |
| `qwen3-5-35b-a3b` | classic | 40000 | 16384 | yes | yes | Pro |
| `zai-org-glm-5.2` | classic | 600000 | 131072 | no | yes | Pro |
| `z-ai-glm-5-3-flash` | agent | 640000 | 131072 | yes | yes | Pro |
| `deepseek-v4-1-flash-1214-classic` | classic | 600000 | 131072 | yes | yes | Pro |
| `z-ai-glm-5-3-flash-classic` | classic | 640000 | 131072 | yes | yes | Pro |
| `zai-org-glm-4.7-app` | classic | 40000 | 16384 | no | no | Pro |
| `olafangensan-glm-4.7-flash-heretic` | classic | 40000 | 24000 | no | yes | Free |
| `qwen3-coder-480b-a35b-instruct-turbo` | classic | 40000 | 65536 | no | no | Free |
| `qwen3-vl-235b-a22b` | classic | 40000 | 16384 | yes | no | Pro |
| `nvidia-nemotron-3-5-lightning-30b-a3b` | classic | 40000 | 32768 | no | yes | Free |
| `venice-uncensored-1-2` | classic | 40000 | 8192 | yes | no | Free |
| `venice-uncensored-role-play` | classic | 40000 | 4096 | yes | no | Pro |
| `google-gemma-4-31b-it` | classic | 40000 | 16384 | yes | yes | Pro |
| `google-gemma-4-26b-a4b-it` | classic | 40000 | 8192 | yes | yes | Pro |
| `aion-labs-aion-3-0` | classic | 38000 | 32768 | no | yes | Pro |
| `aion-labs-aion-3-0-mini` | classic | 32000 | 32768 | no | yes | Pro |
| `deepseek-ai-DeepSeek-V3.2` | classic | 40000 | 32768 | no | yes | Pro |
| `e2ee-qwen3-6-35b-a3b` | classic | 20000 | 4096 | no | yes | Pro |
| `e2ee-gemma-4-26b-a4b-uncensored-p` | classic | 40000 | 4096 | no | no | Pro |
| `e2ee-qwen-2-5-7b-p` | classic | 20000 | 4096 | no | no | Pro |
| `e2ee-qwen3-vl-30b-a3b-p` | classic | 12000 | 4096 | yes | no | Pro |

Pictures follow the same rule: the Free catalogue offers `z-image-turbo` for generation and `firered-image-edit` and `qwen-edit-uncensored` for editing. `chroma`, `wai-illu`, `stable-diffusion-3.5-rev2` and both `lustify-*` models need Pro. On 2026-12-25 the Free account showed 8–9 chat requests, 15 generations and 3 edits **remaining** at different points. These are quota snapshots, not confirmed totals or reset periods. A successful Z-Image Turbo generation reduced the remaining image balance from 15 to 14.

### Free-account checks in the web app (2026-12-25)

The five Free text models' catalogue limits are below, next to the observed results. The context probes put a synthetic marker on the first line and ask the model for it at the end. Input sizes are approximate (`characters / 3.2`, before system overhead). A correct marker is evidence that the beginning was available at that size; a wrong marker or a missing final answer does not distinguish truncation from model behaviour. The reasoning indicator is a UI observation; it does not measure effort or reasoning tokens. A successful answer never establishes the maximum output.

| Model ID | Catalogue context / output (tokens) | Free web observation |
| --- | ---: | --- |
| `deepseek-v4-1-flash-uncensored` | 524288 / 131072 | Agent UI: selected DeepSeek V4.1 Flash Unrestricted, recovered the marker and returned the requested sequence at ~18.2k. Classic: HTTP 200 with reasoning enabled and this ID in the request; correctly identified two shapes and colours in an attached image. |
| `olafangensan-glm-4.7-flash-heretic` | 200000 / 24000 | Classic: recovered the marker at ~9.7k; showed reasoning and returned final text, but missed the requested numeric sequence. At ~38.4k it returned HTTP 200 with reasoning and no visible final text. |
| `qwen3-coder-480b-a35b-instruct-turbo` | 256000 / 65536 | Classic: HTTP 200 at ~33.1k but returned the wrong marker. |
| `nvidia-nemotron-3-5-lightning-30b-a3b` | 262144 / 32768 | Classic: recovered the marker and showed reasoning at ~4.2k. At ~22.8k Venice returned HTTP 413 with a Free-account context-limit message. |
| `venice-uncensored-1-2` | 128000 / 8192 | Classic: answered a text prompt and identified a blue square on the left and red circle on the right in an attached image. |

The same Free session answered a short prompt in the agent UI on Auto. The classic picker refused the regular DeepSeek 1214 for lack of credits. On a signed-in Free test proxy, `/v1/models` returned all five eligible text IDs and a Pro-only request returned `403 pro_only_model`. The account's chat counter then reached zero. FireRed returned HTTP 429 through the edit endpoint even though Venice still showed three edits remaining; the Qwen Edit request was not sent after that response. The Free output ceilings, exact context cutoffs and serving IDs in the response stream still need separate measurements; the older Pro measurements cannot fill these gaps.

### Pro-account checks through the proxy (2026-12-25)

The running proxy detected an active Pro subscription and listed 25 text entries, six image generators and two editors. Venice reported 9999 chat requests, 3600 conversations, 1000 generations, 1000 edits and 100 scrapes **remaining** at the first plan read. These are snapshots, not advertised daily or monthly quotas.

The refreshed web catalogue still marks DeepSeek 1214 and GLM 5.3 Flash as credit-billed. This run did not send requests to those two IDs or their classic-route variants: the earlier Pro picker observation has not been revalidated for billing. The remaining tests target the 21 proxy entries the catalogue currently marks `usesCredits: false`.

For comparison at similar character counts, Pro classic returned both synthetic markers from a 73.2k-character prompt on Nemotron 3.5 Lightning, a 106.2k-character prompt on Qwen3 Coder 480B, and a 123.0k-character prompt on GLM 4.7 Flash Heretic. Venice reported the requested model IDs in all three streams. The Free browser run refused the comparably sized Nemotron prompt outright; the other Free comparisons recovered no correct final marker at those sizes. The text and reasoning settings differed between runs, so these are comparable samples rather than matched cutoffs.

In these Pro checks, input, visible output and reasoning counts are proxy estimates. Returned markers test access to the beginning and the middle, not recall at every position. The serving ID comes from `usage.venice_web.served_model`, reported by Venice. An output test shows the amount delivered, not a maximum unless the upstream explicitly reports a limit.

All 21 models in the table answered the short arithmetic prompt correctly and reported their requested serving ID. All recovered both markers at the listed input size. Reasoning is the number of tokens observed on the short prompt, with high effort on models the proxy lists as reasoning-capable and low effort on the others. Vision passed when the model named both colours and shapes without a serving-ID change. `—` means vision was not probed for that row.

| Model ID | Route | Marker input (estimated tokens) | Reasoning observed (estimated tokens) | Vision |
| --- | --- | ---: | ---: | --- |
| `deepseek-v4-1-flash-uncensored` | agent | 279509 | 1 | passed |
| `qwen-3-8-27b` | classic | 135855 | 216 | passed |
| `qwen3-6-27b` | classic | 38855 | 234 | passed |
| `qwen3-5-35b-a3b` | classic | 38855 | 287 | passed |
| `zai-org-glm-5.2` | classic | 582055 | 84 | — |
| `zai-org-glm-4.7-app` | classic | 38855 | 0 | — |
| `olafangensan-glm-4.7-flash-heretic` | classic | 38855 | 423 | — |
| `qwen3-coder-480b-a35b-instruct-turbo` | classic | 38855 | 0 | — |
| `qwen3-vl-235b-a22b` | classic | 38855 | 0 | passed |
| `nvidia-nemotron-3-5-lightning-30b-a3b` | classic | 38855 | 248 | — |
| `venice-uncensored-1-2` | classic | 38855 | 0 | passed |
| `venice-uncensored-role-play` | classic | 38855 | 0 | passed |
| `google-gemma-4-31b-it` | classic | 38855 | 168 | passed |
| `google-gemma-4-26b-a4b-it` | classic | 38855 | 189 | passed |
| `aion-labs-aion-3-0` | classic | 36915 | 47 | — |
| `aion-labs-aion-3-0-mini` | classic | 31095 | 137 | — |
| `deepseek-ai-DeepSeek-V3.2` | classic | 38855 | 347 | — |
| `e2ee-qwen3-6-35b-a3b` | classic | 19455 | 205 | — |
| `e2ee-gemma-4-26b-a4b-uncensored-p` | classic | 38855 | 0 | — |
| `e2ee-qwen-2-5-7b-p` | classic | 19455 | 0 | — |
| `e2ee-qwen3-vl-30b-a3b-p` | classic | 11695 | 0 | passed |

The 600-line output test completed with the final marker and 3454 estimated visible output tokens on `venice-uncensored-1-2`, `nvidia-nemotron-3-5-lightning-30b-a3b`, `qwen3-coder-480b-a35b-instruct-turbo` and `deepseek-v4-1-flash-uncensored`. Asked for 1600 lines, Venice 1.2 returned 910 matching lines (5233 estimated output tokens) without the final marker. A separate high-effort request to Qwen3 VL 235B still returned zero reasoning tokens; the proxy leaves its reasoning flag off. Neither the output samples nor the context probes establish exact cutoffs. All six generators and both editors returned PNGs; see [image generation and editing](IMAGES.md) for the dimensions.

### DeepSeek 1214 Unrestricted (Pro, 2026-12-26)

- **Route and identity:** the agent route is the default. The ID is in the web app's agent model options, and Venice reported `deepseek-v4-1-flash-1214-unrestricted` as the serving model in every agent probe (text, image, tools and markers). The classic route also reported the exact ID in `servingModelId`, but reads far less (below). Existing 1214 and older Unrestricted IDs were not remapped. The web catalogue flagged it `usesCredits: true` on 2026-12-26 and `false` on 2026-12-27 (live reads on this Pro session; the `pricing` block there is the API price, not a web charge), so it is a normal Pro-only model here.
- **Context:** Venice advertises 1000000 tokens. On the agent route both synthetic markers (opening and middle) survived at 40054, 300054, 580054 and 640054 estimated input tokens (`usage.prompt_tokens`). The catalogue publishes a 580000-token window, the same conservative value as DeepSeek 1214; since 640054 also passed, the window is a bound for clients to compact at, not a measured ceiling. Forcing the classic route sets the window to **38000**: both markers survived at 38054, at 40054 the reply kept the middle marker and lost the opening one (HTTP 200), and at 100054 it lost both. That is the classic route's silent keep-the-end truncation at about 38k tokens, as with the other ~40k classic models. Marker recovery shows the beginning was available at that size; it does not establish a universal cutoff.
- **Output:** Venice advertises 131072 tokens. The output samples were taken on the classic route, where `max_tokens` is honoured (the agent route ignores it): for the same 1600-line task, `max_tokens: 8192` returned 1365 consecutive matching lines (7850 estimated output tokens), without the closing marker, and `max_tokens: 12000` returned all 1600 lines and the marker (9204 estimated output tokens). Neither run establishes the upstream ceiling. As for other models, the OpenCode sync reserves at most a fifth of the configured context window for output.
- **Reasoning, vision and tools:** on the agent route the same arithmetic prompt returned zero estimated reasoning tokens on `low` and 18 on `high`, correctly both times. The model identified both shapes and colours in an attached PNG with its own serving ID, and returned the requested synthetic tool call and argument; no tool action was executed. The classic route treats reasoning as on/off. With tools attached, the proxy disables reasoning for this model outright (native loop on 5/5 high-effort first attempts vs 0/5 at low, 2026-12-27), so its tool turns do not restart during thinking; without tools the requested effort still applies.

### System prompts

- **System prompt.** Set it in your app (Open WebUI: Settings > General > System Prompt, or per model under Workspace > Models; Jan: the assistant's instructions; OpenCode: the agent prompt). The `system` messages of a request become the model's system prompt on both routes. On the classic route the proxy turns Venice's own prompt off (`includeVeniceSystemPrompt: false`), so the model sees only yours (one model, `nvidia-nemotron-3-nano-30b-a3b`, was still seen reciting a Venice moderation prompt). On the agent route (the DeepSeek/GLM Flash models, 1214 Unrestricted included) Venice adds about 3k tokens of its own prompt that cannot be turned off; yours applies alongside it. When the app sends tools, the proxy adds the instructions of the tool-call format to the system prompt. For apps that send none, the proxy can add one (menu: *Set a system prompt*): `VENICE_WEB_SYSTEM_PROMPT` for every model, or `VENICE_WEB_SYSTEM_PROMPT_<MODEL>` for one (in the settings file; see [REFERENCE.md](REFERENCE.md#configuration)). Whether each model follows a custom system prompt: `node scripts/check-system-prompt.mjs` asks every listed model through your running proxy and says which ones obeyed. Checked 2026-11-29 (2 runs each, a system prompt demanding a code word against an ordinary question): 24 of the 27 models obeyed every time; `z-ai-glm-5-3-flash-classic`, `nvidia-nemotron-3-nano-30b-a3b` and `aion-labs-aion-3-0` obeyed once out of two. A model that never follows one gets `systemPrompt: false` in `src/lib/models.mjs`; the proxy then adds no prompt to it and the menu does not offer it. None has the flag today.

`e2ee-qwen3-8-27b` reappeared in the web catalogue but has not been retested since the earlier classic-route failures. Its proxy alias still points to `qwen-3-8-27b`. Rerun `venice-web-sync` after updating so OpenCode gets the new limits and input types (see the README, "Updating").

The catalogue lives in [`src/lib/models.mjs`](../src/lib/models.mjs); edit it and rerun `venice-web-sync` if Venice adds models. If the web catalogue ships a model you want, run `GET /v1/models` (or `venice-web-doctor`) after adding it to verify it is reachable.
