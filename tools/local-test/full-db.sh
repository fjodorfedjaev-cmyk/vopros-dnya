#!/bin/bash
# База «всё сразу» (имя — первый аргумент, по умолчанию md): карточки, Лавка, Дурак, Покер, Верю, модерация, друзья, компании,
# приглашения, опыт, «Что нового» и Домино. Потом: DB=md node server.js
D=${1:-md}
cd "$(dirname "$0")"
./db.sh $D cards-stub.sql profile-stub.sql suggest-stub.sql ../../supabase/cards/01_cards.sql ../../supabase/market/01_market.sql ../../supabase/durak/0[1-8]*.sql \
  ../../supabase/poker/0[1-4]*.sql ../../supabase/market/02_bids.sql ../../supabase/bluff/0[1-4]*.sql ../../supabase/host/01_host.sql \
  ../../supabase/duels/01_duels.sql ../../supabase/members/02_member_profile.sql ../../supabase/push/01_no_card_games.sql ../../supabase/rooms/01_start_3min.sql \
  ../../supabase/suggest/05_show_author.sql moderation-stub.sql ${NOMOD:+} 2>&1 | grep -v NOTICE | tail -1
[ -z "$NOMOD" ] && psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/moderation/01_moderation.sql 2>&1 | grep -v NOTICE | tail -2
true
[ -z "$NOMOD" ] && psql -h /tmp -p 5433 -U postgres -d $D -q -f friends-stub.sql && psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/friends/01_friends.sql 2>&1 | grep -v NOTICE | tail -2
true
[ -z "$NOMOD" ] && psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/companies/01_companies.sql 2>&1 | grep -v NOTICE | tail -2; true
psql -h /tmp -p 5433 -U postgres -d $D -q -f invites-stub.sql && psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/invites/01_invites.sql 2>&1 | grep -v NOTICE | tail -2; true
psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/xp/01_xp.sql 2>&1 | grep -v NOTICE | tail -2; psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f ../../supabase/duels/02_off.sql 2>&1 | grep -v NOTICE | tail -2; true
for f in ../../supabase/whatsnew/01_whats_new.sql ../../supabase/domino/01_domino.sql ../../supabase/shpion/01_shpion.sql ../../supabase/whatsnew/09_shpion.sql ../../supabase/mafia/01_mafia.sql ../../supabase/whatsnew/10_mafia.sql ../../supabase/one_card/01_one_card.sql ../../supabase/whatsnew/11_one_card.sql; do psql -h /tmp -p 5433 -U postgres -d $D -q -v ON_ERROR_STOP=1 -f $f 2>&1 | grep -v NOTICE | tail -2; done
