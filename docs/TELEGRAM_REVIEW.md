# Telegram job review

Career Ops sends a card when a completed evaluation meets your fit cutoff. Open
**Fit & gaps**, **Job description**, or **Application history** in the private
chat. Tap **Overview** to return to the summary. **Shortlist** and **Skip**
save your decision on the Mac. Open Telegram's command menu in your paired
chat for `/start` or `/help` to see the guide, and `/review` to browse pending,
shortlisted, and skipped jobs. You can also use **Review jobs** on a job card.
Commands sent together refresh the same message in the chat.

The worker reads evaluated rows and linked reports in your Career Ops data root.
Keep your existing scan and evaluation workflow running to produce new reports.
The first run puts existing matches in **Pending jobs** without sending a backlog
of alerts. The cutoff defaults to 4/5. If delivery is uncertain, the job remains
in **Pending jobs** and the worker avoids sending a duplicate alert.

## Set up your private chat

1. Create a dedicated bot in [BotFather](https://t.me/BotFather) and keep its
   token private. In the Career Ops checkout, create a private environment file
   using `(umask 077; touch .env.telegram.local)`. Edit it to add
   `TELEGRAM_BOT_TOKEN=<your bot token>`.
2. Run `openssl rand -hex 12` to make a one-time pairing code. In your private
   chat with the bot, send the code by itself or as `/start YOUR_CODE`. Run
   `node --env-file=.env.telegram.local telegram-review.mjs --find-chat-id YOUR_CODE`.
3. Add `TELEGRAM_CHAT_ID=<printed ID>` to the environment file. To customize
   the cutoff, add `TELEGRAM_MIN_SCORE=4` and change the value.
4. Run `node --env-file=.env.telegram.local telegram-review.mjs`, then send
   `/review` to the bot. Check the pending list. A live alert arrives when a
   new qualifying evaluation is written while the worker is running.

For unattended use, run the same worker as a macOS user LaunchAgent. Follow the
[launchd example](AUTOMATION.md#macos--launchd) with a distinct label such as
`io.career-ops.telegram-review`, the absolute checkout as `WorkingDirectory`,
and these `ProgramArguments` in order: the absolute Node executable,
`--env-file=.env.telegram.local`, and `telegram-review.mjs`. Use
`RunAtLoad` and `KeepAlive` instead of the example's calendar interval. Keep
the Mac signed in, awake, and online. Run one worker per bot.

Telegram receives the job details shown in the chat, including personalized
fit evidence on the fit screen. The token stays in your local environment file.
The Mac connects to Telegram through outbound HTTPS and handles decisions from
the configured private chat. Decisions record review intent only. Application
submission, outreach, and recruiter replies still use their existing workflows.
