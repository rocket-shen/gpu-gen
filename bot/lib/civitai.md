# Civitai API

`civitai_search` and `civitai_recipes` only read the public Civitai Site API (`/api/v1/models`, `/api/v1/images`). They never download a model, LoRA, or VAE.

Requests go to `https://civitai.red`. That host is Civitai's other front door onto the same API. `civitai.com:443` connects out from this machine before any HTTP status exists. Set `CIVITAI_API_ORIGIN` only to `https://civitai.red` or `https://civitai.com`. Any other host is rejected, so the token cannot be sent elsewhere. Page links in tool results use the same origin.

A token is optional. Public unauthenticated reads are used when it is absent. Create a key at <https://civitai.com/user/account> (API Keys), then put it in a gitignored env file:

```
# Optional. Leave the value empty, or omit this file, for public reads.
CIVITAI_API_TOKEN=
# CIVITAI_API_KEY is accepted when CIVITAI_API_TOKEN is empty.
# CIVITAI_API_ORIGIN=https://civitai.com
```

Save that as `.agent-serve/civitai.env`. The tools also read `<state-root>/civitai.env` when that directory is the slug subdirectory `.agent-serve/<slug>/` (the same folder as `ssh.env`). A non-empty token beside `ssh.env` wins; otherwise `.agent-serve/civitai.env` is used. The same order applies to `CIVITAI_API_ORIGIN`.

`.agent-serve` is gitignored. Do not commit that file, paste the token into chat, or copy it into the repo. The tools read the token from this file on each call and send it only as an `Authorization: Bearer` header to the allowlisted origin. They do not return the token. If Civitai answers HTTP 429, add a token to raise the rate limit and retry later. A connect failure includes the undici cause (for example `UND_ERR_CONNECT_TIMEOUT`); that is not an HTTP status.
