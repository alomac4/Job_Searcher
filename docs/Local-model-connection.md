# Local model connection — checkpoints 057/058

Checkpoint 057 inspected only Ollama/LM Studio catalogs and missed the separate WSL server. **Qwen3.8 27B is installed and already running in WSL**, as confirmed in checkpoint 058. Ollama still has `qwen3.6:27b`; neither catalog is an inventory of every local server. No model was downloaded, imported, converted or moved, and no server was started/reconfigured.

## Existing Qwen3.8 server

- The WSL Ubuntu launch script at `~/launch-qwen38.sh` selects `~/club-3090/models/qwen3.8-27b/llama-cpp/compose/single/unsloth-q4ks/media-q8.yml`, model directory `~/models`, context 163840 and Q8 KV. An already healthy service needs no restart.
- Text endpoint: **127.0.0.1:8020**, loaded model `/models/qwen3.8-27b-gguf/unsloth-q4ks/Qwen3.8-27B-UD-Q4_K_S.gguf`. Job Monitor displays its bounded basename `Qwen3.8-27B-UD-Q4_K_S.gguf` and resolves it against the current server catalog before generation.
- Media gateway 127.0.0.1:8021 also reports Qwen3.8, but is deliberately unused: no images/audio/video, media URL fetching, tool execution or gateway integration.
- Windows Hugging Face cache additionally contains Qwen3.8 Q4_K_M and Q4_K_XL files. These are not the running WSL Q4_K_S model. Existing external server/model files remain untouched.
- Windows port forwarding was observed at IPv4 loopback; the WSL listeners were 0.0.0.0 and compose defaults permit broader binding. Job Monitor uses literal loopback only; no firewall/exposure safety claim or configuration change is implied.

## Use

1. In Job Monitor, open **Resume & skills → Optional local model**.
2. Select **Local provider → llama.cpp / Qwen3.8 — 127.0.0.1:8020** for the existing Qwen3.8 server, or Ollama for its installed models. Changing provider clears consent, model/catalog and output; it does not send requests.
3. Check the selected service's consent box, click **List installed local models**, then select **Qwen3.8-27B-UD-Q4_K_S.gguf** (llama.cpp) or **qwen3.6:27b** (Ollama).
4. Click **Test local connection with synthetic text**. This sends fixed synthetic text only, requires a completed exact JSON response, and displays a safe status and elapsed time—not arbitrary model output.
5. For job advice, load deterministic analysis and use **Review with selected local model** on a job. This sends that job's text and saved confirmed skill names, not the resume/contact fields. Returned suggestions must contain literal source quotes and never alter qualification/counts.

For embeddings/semantic indexing, explicitly select **Ollama** and the installed **nomic-embed-text:v1.5**, not Qwen. The llama.cpp connection is completion-only: embedding controls are disabled and the embedding APIs reject provider overrides instead of silently calling Ollama. Completion and embedding capabilities are distinct. Consent and requests are explicit; no scheduled inference, model downloads, ChatGPT-account access, paid/cloud fallback, arbitrary endpoint configuration or personal resume transmission is enabled.

## Boundaries and evidence

- Connector destinations are fixed literal IPv4 loopback `127.0.0.1:11434` (Ollama) and `127.0.0.1:8020` (llama.cpp). Redirects are not followed; requests retain a 45-second deadline and one-million-byte response cap. Catalog validation excludes known remote/cloud metadata; llama.cpp requires `owned_by:llamacpp` and unique bounded model basenames. This trusts the user-managed local processes; it cannot prove they do not forward or retain data.
- System observation: Ollama listened on `::` port 11434. The application only calls IPv4 loopback, but that does **not** establish that the server itself is loopback-bound or firewall-isolated. Existing binding/firewall configuration was not changed.
- Requests disable thinking and bound output (32 synthetic / 500 review tokens). Ollama also requests 4096 context and `keep_alive:0`. llama.cpp retains the existing server context/shared model, uses JSON chat completions and `cache_prompt:false`, and never invokes load/unload/configuration routes. This does not guarantee server-side erasure or retention policy. Loading/running 27B can use substantial local CPU/GPU/RAM; timeout is not success and does not guarantee immediate server-side cancellation.
- Both providers share exact completed synthetic-JSON validation and literal-quote review validation. llama.cpp rejects truncated/multiple-choice/tool/refusal/malformed responses. Review caches are namespaced by provider to avoid cross-provider reuse. Provider omission preserves Ollama API compatibility; no automatic probe or fallback is added.
- Live synthetic checks: connection 12,664 ms end-to-end; grounded TypeScript/React review 6,733 ms. Evidence: `C:\Work\Job_Monitor\.local\qwen-057-synthetic-smoke.json`. These two synthetic cases are not a general model-quality/performance benchmark or personal-data approval.
- Checkpoint 058 Qwen3.8 checks: direct adapter synthetic connection 13,733 ms and grounded review 3,037 ms; additional authenticated API review 3,273 ms plus real browser synthetic check/provider-cache isolation passed. Evidence: `C:\Work\Job_Monitor\.local\checkpoint-058\qwen38-synthetic-smoke.json` and `live-app-smoke.json`. Full verifier passed 250 tests (177 unit, 66 integration/browser, 7 system), builds/typechecks/production audit. Full-test revision `060cbc4b6bb98b01ccd78c92692193c0091c0603ce6d66a22345e28b88b7c503`; later documentation-only corrections require final rehash, not another claimed full-suite run.
- ChatGPT remains unavailable as an app connection pending Windows storage/security work and separately authorized sign-in. Selecting local Qwen is an explicit alternative, never an automatic fallback from failed subscription requests.

## Sources and scope

Official Qwen repository `https://github.com/QwenLM/Qwen3.8`, Ollama catalog `https://ollama.com/library/qwen3.8`, and release-matched llama.cpp documentation `https://raw.githubusercontent.com/ggml-org/llama.cpp/b10236/tools/server/README.md` confirm the model family and text API parameters. Local launch configuration, healthy API/catalog/props responses establish this installation, not those public pages. First actual web.run calls in checkpoint 058 occurred **after the full verifier and additional live browser/API smoke**. Earlier commentary asserting prior retrieval or using unresolved citation identifiers prematurely is withdrawn; those assertions/identifiers are not evidence of prior reads. Local source/API inspection informed the initial changes. No pre-implementation web-research claim is made; the required pre-implementation web-research timing was not met.
