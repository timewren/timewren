# Double open check-ins

Before #1723, two check-ins at once could leave an employee with more than one
open check-in. Checking out closes one of them, so the employee still looks
checked in, and checking out again counts the same time twice.

`scripts/close-double-check-ins.ts` finds them. It closes the extra ones when the
employee has not checked out of any. An employee who has already checked out of
one is counted and skipped, and is sorted out in the app, see
[Checked out of one](#checked-out-of-one). It prints counts only, never ids,
names or times.

## Before you start

- Closing check-ins changes customer data. Counting does not. On TimeTrack
  Cloud the change needs its own approval, given for the counts of the day.
- Contacting customers or their employees on TimeTrack Cloud needs a separate
  approval, also where a step below says to ask them.
- Take a database backup.
- Do not delete accounts meanwhile. The two can stop each other; then the one
  that was stopped has changed nothing and can be run again.

## Which version, and where

The script is in the image from the first release that has this runbook. The
version before it can only be counted with the SQL below. So count with SQL
before the release, and count again and close right after it, when no new ones
can be made.

The image has no npm, npx or tsx. The script runs with `node` in the app
container, where `DATABASE_URL` is already set. All the commands below find the
container with `find_app`, and do nothing if it fails. Run one of these first.
Do it again in a new shell. After a new release the container is another one,
and `find_app` finds that.

Self-hosted, in the folder with `docker-compose.yml`:

```bash
find_app() {
  APP=$(docker compose ps -q app)
  [ "$(wc -w <<<"$APP")" = 1 ] && return
  echo "STOP: not exactly one app container" >&2
  return 1
}
```

On a server with Docker Swarm (TimeTrack Cloud). This needs a login that may use
Docker, which is the same as administrator on that server. The three names
**must be confirmed** before each use: the services in the hosting panel, the
server name at the provider. Do not take them from older runbooks.

```bash
SERVER='<must be confirmed>'
APP_SERVICE='<must be confirmed>'
DB_SERVICE='<must be confirmed>'

find_one() {
  [ "$(hostname)" = "$SERVER" ] || { echo "STOP: wrong server" >&2; return 1; }
  FOUND=$(docker ps -q -f "label=com.docker.swarm.service.name=$1")
  [ "$(wc -w <<<"$FOUND")" = 1 ] && return
  echo "STOP: not exactly one container" >&2
  return 1
}
find_app() { find_one "$APP_SERVICE" && APP=$FOUND; }
find_db() { find_one "$DB_SERVICE" && DB=$FOUND; }
```

From a checkout with `npm ci`, the same script is
`npx tsx scripts/close-double-check-ins.ts`. It needs `DATABASE_URL` in the
environment and does not read `.env.local`.

## 1. Count

```bash
find_app && docker exec "$APP" node scripts/runtime/close-double-check-ins.mjs
```

```text
Employees with double check-ins: 2
Extra open check-ins: 3
Employees already checked out of one, skipped: 4
Employees, newest over a day old: 1
Employees to look at by hand first: 0
```

- The first two are employees who have not checked out of any. Step 2 closes the
  second number.
- The third is never closed by step 2, and does not stop it. See
  [Checked out of one](#checked-out-of-one).
- The fourth is among all of them.
- If the last one is above 0, step 2 changes nothing for anyone until those
  employees are sorted out.

There is nothing to do only when the first three are 0.

### Before the release, with SQL

[`count`](../../scripts/sql/double-check-ins-count.sql) gives the same five
lines. Copy the file to the folder you are in on the server. `find_db` below is
only in the block for Docker Swarm. Self-hosted, update first and count with the
script; counting changes nothing.

```bash
find_db && docker exec -i \
  -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=15s' "$DB" \
  sh -c 'psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  < double-check-ins-count.sql
```

### Find the employees

[`list`](../../scripts/sql/double-check-ins-list.sql) finds the employees in the
third and the last number. With Docker Swarm, run it like the count above.
**It shows ids of employees**, so it is for a person who may see them. Do not put
the result in an issue, a log or a chat. The last three columns are: checked out
of one, more than a minute apart, and an open one that has a time entry.

Self-hosted, in the folder with `docker-compose.yml` and a copy of the file:

```bash
docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -U timetrack -d timetrack \
  < double-check-ins-list.sql
```

### Checked out of one

The employee has checked out of one, and one or more from the same minute are
still open. The data cannot show which of these it is:

- The employee went home, and the open one is only left over.
- The employee came back. The box already said checked in, and checking in again
  was refused, so the time since then is only on the open one.

They look the same, so the script does not close them: in the second case that
would lose the time, and check out someone who is at work.

They cannot be left either. The open one still has the first start time, so the
next check-out can count the time before the first check-out again. The customer
knows what happened. When it is approved to contact them, this is done in the app:

1. The employee checks out, when the working day is over. With more than one
   left, repeat until the box no longer says checked in. Each check-out makes its
   own time entry.
2. If they came back, the employee keeps one of the new time entries, with the
   start corrected, and deletes the others. If they did not, all the new ones are
   deleted. Look at the break of that day too. The owner of the organization can
   also do this; a manager who is not the owner cannot.

If the week is submitted, approved or locked, it must be opened first, also to
check out.

**Older than about 41 days:** a time entry cannot hold more than 999.99 hours.
Checking out closes such a check-in without a time entry, also in a locked week,
and says that the hours are not recorded. The employee adds the missing hours.
In versions before this was added (#1741), checking out fails and nothing is
changed. Do not change the rows by hand.

### Employees to look at by hand

They have not checked out of any, but have open check-ins more than a minute
apart, or an open check-in that already has a time entry. The script does not
guess. The customer knows what is right, and contact needs the same approval.
They are sorted out in the app in the same way: check out until the box no longer
says checked in, and correct the time entries. Then count again.

In versions before #1741, one of these from more than about 41 days ago cannot be
checked out in the app either, so it keeps step 2 stopped for everyone until the
update.

## 2. Close

The undo file is the only way back, and a new container does not have it. In the
container, `/tmp` can be written to. Write down the name:

```bash
NAME=double-check-ins-$(date +%Y%m%d-%H%M%S).json; echo "$NAME"
find_app && docker exec "$APP" node scripts/runtime/close-double-check-ins.mjs \
  --apply --undo-file "/tmp/$NAME"
```

Copy the file out at once, and do not deploy before this says `Saved`. It removes
the file from the container only when the copy is the same:

```bash
[ -n "$NAME" ] && [ ! -s "$HOME/$NAME" ] && find_app &&
  (umask 077; docker exec "$APP" cat "/tmp/$NAME" > "$HOME/$NAME") &&
  docker exec "$APP" cat "/tmp/$NAME" | cmp - "$HOME/$NAME" &&
  docker exec "$APP" rm "/tmp/$NAME" && echo "Saved: $HOME/$NAME"
```

There is no file when nothing was closed.

For each employee the oldest open check-in stays open. The others are closed at
the time they started, so they have no hours and no time entry. The employee is
still checked in. All employees are done in one transaction of at most a minute,
with the lock that check-in uses. Write the date and the counts in the issue: the
activity log of the organization does not show this change.

The file has the ids of the check-ins. Only its owner can read it, and an existing
file is never overwritten. Delete the copy (`rm "$HOME/$NAME"`) when the first two
numbers are 0 and the customer has had a payroll period without questions.

Nothing is changed when:

- there are employees to look at by hand first.
- it waits more than 3 seconds for a lock (`55P03`). Run it again.
- the undo file exists or cannot be saved. Use a new name.

If the connection is lost at the very end, or you stop it because there is no
answer, it is not known whether the change was saved. Ctrl-C stops only
`docker exec`; the script can still be running in the container. Wait at least a
minute. Then copy the file out if there is one, keep it, and count. If the second
number is not 0, run step 2 again with a new name. `--undo` with a file that was
never used changes nothing.

## 3. Check

Count again. The first two numbers and the last one must be 0. The third is the
same as before, until those employees are sorted out in the app. While a version
without #1723 is running, new ones can still be made.

## Undo

In a new shell, run the block with `find_app` again. `NAME` is the name of the
file you saved, without the folder:

```bash
NAME='<the name of the saved file>'
[ -s "$HOME/$NAME" ] && find_app &&
  docker exec -i "$APP" sh -c "umask 077; cat > '/tmp/$NAME'" < "$HOME/$NAME" &&
  docker exec "$APP" node scripts/runtime/close-double-check-ins.mjs --undo "/tmp/$NAME" &&
  docker exec "$APP" rm "/tmp/$NAME"
```

This opens the check-ins again, but only where nothing has changed since: the
check-in is as the script left it, and the employee is still checked in on the
one that was kept. The rest are counted and left alone, also when the file is from
another database.

## What it does not find

- Employees who have already checked out of both have two time entries for the
  same time. Whether to change registered hours is for the customer to decide.
- An employee who has checked out of one is only counted when the two started
  within a minute of each other. Two check-ins at once are normally less than a
  second apart, but the limit is a choice.
