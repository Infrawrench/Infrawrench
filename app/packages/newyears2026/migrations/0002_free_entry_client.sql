-- The address and browser that submitted a free entry, kept to review
-- automated or duplicate entries. Activity entries leave both NULL. Erased
-- with the rest of the entries row.
ALTER TABLE entries ADD COLUMN ip TEXT;
ALTER TABLE entries ADD COLUMN user_agent TEXT;
