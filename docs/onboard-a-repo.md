# Onboard a repo for Harbor builds (635E)

Harbor files a GOAL issue in a repo, and that repo's own GitHub Actions runs Claude Code, which opens a PR. Harbor never pushes code itself. Do these steps once per repo. It takes about ten minutes from a phone or laptop.

## 1. Allow the repo in Harbor

Add it to `BUILD_REPOS` in `harbor.config.env` as `owner/repo`, comma-separated. `INTAKE_GH_REPO` is always included and is the default. Then run **Deploy Harbor** (Actions → Deploy Harbor → Run workflow).

## 2. Let Harbor's token reach it

The `INTAKE_GH_TOKEN` fine-grained token must include this repo, with **Issues: read and write**, **Contents: read** (Contents is used to check step 3) and **Pull requests: read and write** (write is for the `touches-checks` label, follow-ups and notes sent back; the Builds board and Bridge read PRs from GitHub; without it, Shipped falls back to merges on main and open PRs can't be seen, and the Bridge says so). Edit it at GitHub → Settings → Developer settings → Fine-grained tokens. Use a token owned by a person with write access. The builder only runs for issues from owners, members and collaborators.

## 3. Add the builder workflow

Copy `templates/builder/claude.yml` from harbor-edge to `.github/workflows/claude.yml` in the repo. If the repo has no `package-lock.json`, delete the two Node steps. Harbor treats the repo as **onboarded** once this file exists. Until then a ✅ card waits and says why.

## 4. Add the API key

In the repo, go to Settings → Secrets and variables → Actions and add `ANTHROPIC_API_KEY`. Never paste it in chat.

## 5. Protect main

In Settings → Branches (or Rules), add a rule for `main` that requires a pull request and one approval. Add `.github/CODEOWNERS` with `* @connordmcneely96` (plus your partner) so a person always reviews. Builds open PRs and never merge or deploy them.

## 6. Send status back to Harbor

In Settings → Webhooks → Add webhook:

- Payload URL: `https://<your harbor domain>/_github/hook`
- Content type: `application/json`
- Secret: the same value as the `HARBOR_WEBHOOK_SECRET` repo secret in harbor-edge (GitHub refuses secret names that start with `GITHUB_`; the Worker reads it as `GITHUB_WEBHOOK_SECRET`)
- Events: **Issues**, **Pull requests**, **Check suites** and **Workflow runs**

## Use it

In the card's thread, say `@LLD Agent target <ID> <repo>`, for example `target 1a2b3c4d…9f8e7d harbor-edge`. Then react ✅. If you skip `target`, the card builds in the default repo. `@LLD Agent repos` lists the allowed repos and shows whether each one is ready.
