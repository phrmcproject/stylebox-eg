# Activating the Telegram bot (after the user saves the token in the vault link)

Project ref: erkzwxqkfntjtqmjckwc · function: telegram-bot · secret entry: "Telegram bot token (ستايل بوكس)"

1. Add the bot token as a Supabase secret, typing it with the vault (never read it):
   - Open https://supabase.com/dashboard/project/erkzwxqkfntjtqmjckwc/settings/functions (Edge Functions secrets)
   - New secret, name `TELEGRAM_BOT_TOKEN`
   - `tools vault fill --kind login --name 'Telegram bot token (ستايل بوكس)' --key password --field-ref=<ref>`
2. Register the webhook (SETUP_KEY lives in /workspace/shein-egypt/.setup_key):
   `curl -H "x-setup-key: $(cat .setup_key)" "https://erkzwxqkfntjtqmjckwc.supabase.co/functions/v1/telegram-bot?action=setwebhook"`
   Check with `?action=webhookinfo`.
3. Ask the user to send /start to the bot once; read the chat id from the Supabase edge-function logs
   (or from bot_sessions), then set secret `OWNER_CHAT_ID` so every order pings him.
4. Test the whole flow from a real Telegram chat and confirm the row lands in public.orders.

Management API token: vault entry "Supabase PAT (stylebox-eg agent, 7 days)".
