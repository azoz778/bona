#!/usr/bin/env bash
# Run ON THE VPS (auto-deploy.sh does). Sends the text on stdin to the owner on Telegram, through the bot and chat of
# Uptime Kuma's active Telegram notification "Telegram — Hermes bot → owner": the same source and the same query as
# /usr/local/lib/power-back/power-back-check.py on this server. It needs no AI and not bona-api, so it works while the
# API is down. Exit 0 = Telegram took the message; anything else = not sent (the caller keeps it and tries again).
# Never prints the token or the chat id: both reach curl on stdin (a curl config), not on its command line, so
# neither is in a process list.
set -uo pipefail
api=${BONA_TELEGRAM_API:-https://api.telegram.org}
text=$(cat)
[ -n "$text" ] || { echo "telegram-send: no text on stdin" >&2; exit 2; }
# The notification is named with an em dash and an arrow: matched by a pattern with no such character, as power-back does.
sql="select json_extract(config,'\$.telegramBotToken')||char(10)||json_extract(config,'\$.telegramChatID') from notification where json_extract(config,'\$.type')='telegram' and active=1 and name like 'Telegram%Hermes bot%owner%' order by is_default desc, id limit 1"
conf=$(timeout 20 docker exec uptime-kuma sqlite3 -readonly /app/data/kuma.db "$sql" 2>/dev/null) \
  || { echo "telegram-send: could not read the Telegram notification from Uptime Kuma" >&2; exit 1; }
token=${conf%%$'\n'*}
chat=${conf#*$'\n'}
if [ -z "$token" ] || [ -z "$chat" ] || [ "$chat" = "$conf" ]; then echo "telegram-send: Uptime Kuma has no active Telegram notification to the owner" >&2; exit 1; fi
answer=$(printf 'url = "%s/bot%s/sendMessage"\ndata-urlencode = "chat_id=%s"\n' "$api" "$token" "$chat" \
  | curl -sS -K - --max-time 20 --data-urlencode "text=$text" 2>/dev/null) \
  || { echo "telegram-send: Telegram did not answer" >&2; exit 1; }
case $answer in *'"ok":true'*) exit 0 ;; esac
echo "telegram-send: Telegram did not take the message" >&2
exit 1
