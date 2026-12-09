# Changelog

Newest first. Add an entry with every push.

## 2026-12-10

**Daily recap**

- **Says what it covers**: each recap starts with the period it covers, for example "Covers Wed 9 Dec, 12:00 AM to Thu 10 Dec, 3:00 AM", in the group's timezone
- **Covers the hours before it was due**: a recap that runs late, after a restart, no longer skips the start of its period or adds messages sent after it was due
- **Skips quiet days**: a new setting, "Skip if fewer messages than" (10 unless changed), saves AI when the group barely talked. "Make a recap" in the panel always makes one
- **Busy days have a limit**: a recap covers at most "Most messages per summary" (the latest ones), like other summaries, and says so
- Greetings no longer say "today", since a recap made after midnight covers the day before

## 2026-12-09

- **Black and white look**: the panel and summary pages use black and white instead of green
- **Summaries look the same everywhere**: the Summarise screen and Answers show a summary laid out like its public page, with the group, date, message count, reading time and any note on top
- **Share publicly**: a summary or recap made in the panel, or listed in Answers, can be turned into a public link to copy or share. Anyone with the link can read it without logging in, until it expires or you click Stop sharing
- **Members screen**: shows WhatsApp @usernames, for people who hide their number
- **Groups screen**: linked and not linked groups are listed separately, with Link and Unlink buttons (these replace Approve, Turn on and Turn off)

## 2026-12-08

**Only me**

- **Only me mode** (Settings): link your own number and read summaries in the panel. The bot saves approved groups' messages, yours included, but sends nothing on WhatsApp and ignores commands and private chats
- **Summarise screen**: admins ask for a summary or an explanation in the panel, in either mode
- **Remove WhatsApp account** (Settings): unlinks the number and shows a new QR code
- **Delete all data** (Settings): deletes everything except admin logins and the linked account

First version:

- **Bot**: saves approved groups' messages, answers `explain` and `/` commands by DM, and understands plain questions such as "@Bot what is ROI?"
- **Media**: reads voice notes, images, documents, links and (if turned on) videos
- **Summary links**: summaries and recaps can be sent as a private web page that needs no login
- **Daily recap**: the admin picks the time, timezone, days, hours covered and who gets it, and can send one right away
- **Answers screen**: admins see every summary, explanation and recap, and who asked for it
- **Messages screen**: filter by type, with counts, and sort by newest, oldest or type
- **Budgets**: daily and monthly AI spending limits per group
- **Panel**: works on phones, with dark mode
- Deployment files for Coolify and Vercel
