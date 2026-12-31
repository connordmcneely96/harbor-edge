# Mailbox: forward an email and it becomes a card (runway 25, part 2)

An email from someone on the list becomes a card in the digest, like a link dropped in #inbox. Anything odd waits for a person. Harbor never replies to an email, and an email never approves, merges, spends, deploys or deletes.

## What the hook does

`POST https://<APEX_DOMAIN>/_mail/hook`

| Answer | Meaning |
|---|---|
| 404 | Off. `MAIL_HOOK_SECRET` is not set. |
| 401 | The signature is wrong or the time is more than five minutes off. Checked first, before the size. |
| 413 | Signed, but over 256 KB. |
| 400 | Signed, but not a readable mail. A refusal: the mail service should not retry. |
| 429 | Today's card limit (20, UTC day) is used up. Try again later. |
| 503 | Harbor's storage is down. Try again: the mail service retries. |
| 200 | Recorded (card, held, or a repeat of one already seen). |

The signature (Svix scheme: `svix-id`, `svix-timestamp`, `svix-signature`) covers the time and the whole body, which holds the sender, the recipient and the text. The same message id twice makes one card.

- **Accepted** (sender on the list, the mail service says the sender's domain passed its checks, nothing suspicious): goes in through the normal intake and shows up as a card at the next run (about 90 seconds). The part after `+` in the address picks the kind: `harbor+idea@`, `harbor+bug@`, anything else is a note.
- **Held**: joins the held messages with its reason (sender not on the list, domain did not pass its checks, attachment kind not allowed, looks like a key or password, gives orders to a model, asks for an approve/merge/spend/deploy/delete). The line in the digest shows the source and the reason, never the mail's words, and Harbor does not keep the words. Release or Drop in the held list only records the decision: to turn a held mail into a card, add the sender to the list and forward it again.
- **Attachments** are listed by name and kind on the card, also the ones marked as part of the text. None is opened.

## Connor's steps (phone browser)

1. In the mail service (the one that signs with Svix, such as Resend), add a webhook for incoming mail to `https://<APEX_DOMAIN>/_mail/hook` and copy its signing secret (starts with `whsec_`).
2. In Cloudflare: **Workers & Pages** → the Harbor Worker → **Settings** → **Variables and Secrets** → **Add**. Type **Secret**, name `MAIL_HOOK_SECRET`, paste the signing secret, **Deploy**. Until it is set the address answers 404.
3. Add `MAIL_SENDERS` the same way (Type **Secret** is fine, it is a list of addresses): comma-separated, such as `name@example.com,other@example.com`. Empty means nobody is known, so every mail is held.
4. Optional: `MAIL_ATTACHMENT_KINDS`, comma-separated (default `pdf,png,jpg,txt`; set it empty to hold any mail with an attachment).
5. Send yourself a test mail from a listed address and watch the digest.

## What to set

Names only. Values go in Cloudflare or GitHub Secrets, never in a file, chat or log.

- `MAIL_HOOK_SECRET` (secret): the mail service's signing secret.
- `MAIL_SENDERS`: addresses we know.
- `MAIL_ATTACHMENT_KINDS`: allowed attachment kinds.

## Needs a change outside this pull request

This build did not touch `harbor.config.env`, `.github/` or `setup.sh`'s variable lists, so the three names are not yet carried by the deploy. Set in the Cloudflare dashboard as above, they survive a deploy. To carry them from GitHub instead, a person adds them to `.github/workflows/deploy.yml` (secrets) and to the name list in `setup.sh`.

## Not checked

The real mail service's payload was not available. `parseMail` reads `id`, `from`, `to`, `subject`, `text`, `html`, `date`, `attachments[{name|filename, type|content_type}]` and `authenticated` (a real `true` only), at the top level or under `data`. If the service sends a different shape, it answers 400 until `parseMail` is adjusted. Mail services that send only a pointer (no body) need a fetch step, which is not built.
