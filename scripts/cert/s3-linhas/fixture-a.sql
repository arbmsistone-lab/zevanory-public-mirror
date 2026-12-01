-- Fixture sintética A (sem dados reais): ordem física de colunas "original".
CREATE TABLE inbound (email_id text PRIMARY KEY, state text, attempts integer, created_at timestamptz, updated_at timestamptz, last_reason text, j jsonb, n numeric(12,2), ta text[], b boolean, u uuid, d date, tv tsvector);
INSERT INTO inbound VALUES
 ('e1','new',0,'2026-11-19 10:00:00+00','2026-11-19 10:00:01+00',NULL,'{"b":1,"a":"ç"}',12.50,'{"x y",NULL}',true,'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11','2026-11-19','a b'),
 ('e2','sent',3,'2026-11-20 00:00:00+00','2026-11-20 00:00:00.123456+00','',NULL,NULL,'{}',false,NULL,NULL,NULL),
 ('e3','new',1,'2026-11-21 23:59:59+00',NULL,'falha "x" & <y>','[]',-0.01,NULL,NULL,'00000000-0000-0000-0000-000000000000','infinity','');
CREATE TABLE nopk (k text, v integer);
INSERT INTO nopk VALUES ('a',1),('a',1),('b',NULL),(NULL,2);
CREATE TABLE multi (a int, b text, c text, PRIMARY KEY (b, a));
INSERT INTO multi VALUES (1,'x','um'),(2,'x','dois'),(1,'y',NULL);
