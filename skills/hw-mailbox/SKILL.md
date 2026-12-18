---
name: hw-mailbox
description: Set up the sending side of cold email the safe way - a separate sending domain, SPF, DKIM and DMARC, mailboxes connected to Hedwig, and the ramp from 10 a day. Checks the DNS records with a script and says exactly which record to add. Use when someone is starting cold email, buying a domain for outreach, connecting a mailbox to Hedwig, asks about SPF, DKIM or DMARC, warm-up, or why their emails land in spam.
---

# HW mailbox: domain, records, mailboxes, ramp

Do it once, in this order. Each step has a check.

## 1. A separate sending domain

Never send cold email from the domain your company lives on. If it gets a bad name, your invoices and your
team's mail go to spam with it. Buy a second domain that reads like yours (`getexample.com`, `example-mail.com`),
point its website at the main one, and send only from it.

## 2. One or two mailboxes on it

Use a normal mailbox provider (Google Workspace, Microsoft 365, or any provider with IMAP and SMTP). Real names,
real people, a signature, a profile picture. Hedwig sends through the mailbox itself and never relays mail.

## 3. SPF, DKIM, DMARC

Add the three records at the DNS host of the **sending** domain:
- **SPF**: one TXT record on the domain, `v=spf1 include:<provider> -all` (`_spf.google.com` for Google,
  `spf.protection.outlook.com` for Microsoft). One SPF record only: two break both.
- **DKIM**: the provider shows a host name and a value; copy both exactly.
- **DMARC**: a TXT record on `_dmarc.<domain>`: start with `v=DMARC1; p=none; rua=mailto:<you>` and move to
  `p=quarantine` after a few clean weeks.

Check with `python3 scripts/check_dns.py getexample.com --main-domain example.com`.
It looks the records up (with `dig` when present, else DNS over HTTPS) and prints PASS or FIX lines with the exact
record to add. Where the computer can't look up DNS, paste the records into a JSON file and use
`--records records.json` (`{"txt": {"getexample.com": ["v=spf1 ..."], "_dmarc.getexample.com": ["v=DMARC1; ..."]}}`).
Hedwig runs the same check itself on the Mailboxes screen.

## 4. Connect the mailboxes to Hedwig

On the Emails screen: IMAP and SMTP with the mailbox password (an app password for Google), or sign in with
Microsoft for Microsoft 365. Never put a password in chat or in a file. With the Hedwig MCP connected,
`mailbox_list` and `mailbox_check` confirm the connection.

## 5. The ramp

New mailboxes start at **10 sends a day and add 5 each full week** until they reach their limit, **30 sends a day** by
default. That is 4 weeks to full speed: 10, 15, 20, 25, 30. Hedwig applies it by itself when the ramp is on
(`mailbox_update` with `rampEnabled: true`). Don't raise the limit to go faster: more mailboxes is the safe way to
send more.

## Done when

`check_dns.py` prints no FIX line, every mailbox shows active in `mailbox_list`, and the ramp is on. Then go to
**hw-finder**. If DNS still fails after an hour, the record is usually on the wrong host name or the domain has two
SPF records.
