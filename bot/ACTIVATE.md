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

## Operator queue (how a standing operator agent works)

Base: `https://erkzwxqkfntjtqmjckwc.supabase.co/functions/v1/telegram-bot`
Auth header: `x-setup-key` — vault login "StyleBox operator key (x-setup-key)" (site erkzwxqkfntjtqmjckwc.supabase.co).

- `GET ?action=pending` — merged queue. Telegram items: `{source:"telegram", chat_id, link, requested_at}`. Website items: `{source:"site", ref, name, phone, city, address, link, category, note, requested_at}`.
- `POST ?action=quote` `{"chat_id":…,"price_usd":…,"category":"clothing","colors":["أسود","نبيتي"],"sizes":["M","L"]}` — Telegram: saves the price and category; with `colors`/`sizes` the customer picks them as buttons (colour then size), then gets the breakdown; without a category the old category buttons are the fallback.
- `POST ?action=quote_site` `{"ref":…,"price_usd":…,"category":"clothing","colors":[…],"sizes":[…]}` — Website: saves price/total/deposit, returns a ready `whatsapp` link with the quote message for the operator to send.
- `POST ?action=reject` `{"chat_id":…,"reason":…}` / `POST ?action=reject_site` `{"ref":…}` — close out.
- `POST ?action=notify` `{"chat_id":…,"text":…}` — one-off message.

Tables: `bot_sessions` (Telegram flow state, `status='awaiting_price'`), `site_requests` (website requests, same status), `orders` (confirmed orders).

Reading a SHEIN price: open the product link in the cloud browser as a guest — it passes the risk challenge; the profile shows the Saudi store, so prices come back in SAR (÷3.75 = USD).

## Quoting rules (learned the hard way)

- Only the operator agent calls `?action=quote` / `?action=quote_site`. Main and other agents route quote requests to it.
- Read the price from the **Saudi store** (`m.shein.com/ar-en/...` or the app share link), never the US storefront: the two differ by ~25% on the same SKU and only the Saudi price is what the buying account is charged. SAR ÷ 3.75 = USD.
- SHEIN prices vary **per size** (e.g. Coffee Brown XS SR90 → L SR95). Quote the **highest variant price per colour** so a larger size never undercharges; we absorb the small difference.
- Test sessions never alert the owner: chat ids below 1,000,000 and any id in the `TEST_CHAT_IDS` secret are silent.
