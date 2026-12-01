-- Contraprovas em B: 1 ausente, 1 adicional, 1 divergente (NULL -> ''), 1 divergente de tipo/escala; multiconjunto sem PK.
DELETE FROM inbound WHERE email_id = 'e2';
INSERT INTO inbound (email_id,state,attempts) VALUES ('e9','new',0);
UPDATE inbound SET last_reason = '' WHERE email_id = 'e1';
UPDATE multi SET c = 'um ' WHERE b = 'x' AND a = 1;
DELETE FROM nopk WHERE ctid = (SELECT ctid FROM nopk WHERE k = 'a' LIMIT 1);
INSERT INTO nopk VALUES (3,'c');
