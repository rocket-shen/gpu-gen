# Civitai API token

`civitai_search` and `civitai_recipes` only read the public Civitai Site API (`/api/v1/models`, `/api/v1/images`). They never download a model, LoRA, or VAE.

A token is optional. Public unauthenticated reads are used when it is absent. Create a key at <https://civitai.com/user/account> (API Keys), then put it in a gitignored env file:

```
# Optional. Leave the value empty, or omit this file, for public reads.
CIVITAI_API_TOKEN=
```

Save that as `.agent-serve/civitai.env`. The tools also read `<state-root>/civitai.env` when that directory is the slug subdirectory `.agent-serve/<slug>/` (the same folder as `ssh.env`). A non-empty token beside `ssh.env` wins; otherwise `.agent-serve/civitai.env` is used.

`.agent-serve` is gitignored. Do not commit that file, paste the token into chat, or copy it into the repo. The tools read `CIVITAI_API_TOKEN` from this file on each call and send it only as an `Authorization: Bearer` header. They do not return the token. If Civitai answers HTTP 429, add a token to raise the rate limit and retry later.
