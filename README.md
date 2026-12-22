# Bona Real Estate

Source of [bona-real-estate.com](https://bona-real-estate.com): a static Astro site published on GitHub
Pages from `main`, plus the back-office services in `services/` (concierge API, WhatsApp intake; see
`services/README.md`). This repo is public: no client data, phone numbers or withheld prices go in here.
Rules for every agent and every change are in `AGENTS.md`.

## Who works on this repo

- **Work arrives as tickets.** Changes to Bona are filed on the Paperclip board (company ATO, project
  "Bona Real Estate"). The team's Chief of Staff plans each ticket; the Bona Builder (or the Developer)
  makes the change on a `pc/<ticket>-...` branch and opens the pull request.
- **A pull request merges by itself.** The repo lives on our own Git server (GitHub holds a copy of
  `main`, which starts the deploy). A pull request merges when CI is green and the review verdicts are
  SHIP for its head commit: Claude reviews every change; Codex reviews the important file kinds
  (money, sign-in, secrets, production data, deploy and CI). Nobody merges by hand.
- **The merge is checked live.** After the merge, pc-deploy-watch confirms that the change is live and
  closes the ticket.
