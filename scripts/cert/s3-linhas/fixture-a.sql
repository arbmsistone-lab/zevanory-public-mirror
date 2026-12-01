-- Fixture sintética A (sem dados reais). PK com e-mails fictícios para provar que nenhum valor de PK sai (NC-01).
CREATE TABLE inbound (email text PRIMARY KEY, state text, attempts integer, created_at timestamptz, updated_at timestamptz, expires_at timestamptz,
  last_reason text, j jsonb, n numeric(12,2), ta text[], b boolean, u uuid, d date, tv tsvector);
INSERT INTO inbound VALUES
 ('ana@exemplo.invalid','new',0,'2026-11-19 10:00:00+00','2026-11-19 10:00:01+00',NULL,NULL,'{"b":1,"a":"ç"}',12.50,'{"x y",NULL}',true,'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11','2026-11-19','a b'),
 ('bia@exemplo.invalid','sent',3,'2026-11-18 00:00:00+00','2026-11-18 00:00:00.123456+00','2026-11-20 00:00:00+00','',NULL,NULL,'{}',false,NULL,NULL,NULL),
 ('caio@exemplo.invalid','new',1,'2026-11-21 23:59:59+00',NULL,NULL,'falha "x" & <y>','[]',-0.01,NULL,NULL,'00000000-0000-0000-0000-000000000000','infinity',''),
 ('duda@exemplo.invalid','new',0,'2026-11-10 08:00:00+00',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
CREATE TABLE nopk (k text, v integer);
INSERT INTO nopk VALUES ('a',1),('a',1),('b',NULL),(NULL,2);
CREATE TABLE multi (a int, b text, c text, PRIMARY KEY (b, a));
INSERT INTO multi VALUES (1,'x','um'),(2,'x','dois'),(1,'y',NULL);
CREATE TABLE vazia (id bigint PRIMARY KEY, criado_em timestamptz);
