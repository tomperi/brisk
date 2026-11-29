-- Everyone who has signed in, for the team list and @mentions. Filled by the
-- auth middleware; there is no sign-up step and no way to remove a row by API.
CREATE TABLE users (
  email TEXT PRIMARY KEY,         -- lowercased
  local TEXT NOT NULL,            -- the part before @, for @handle lookups
  name TEXT NOT NULL,
  picture TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

CREATE INDEX users_by_local ON users (local);
