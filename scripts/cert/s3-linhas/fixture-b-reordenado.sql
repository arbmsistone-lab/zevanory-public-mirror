-- Fixture sintética B: MESMOS dados de A, colunas em outra ordem física e tsvector diferente (excluído da comparação).
CREATE TABLE inbound (tv tsvector, expires_at timestamptz, created_at timestamptz, updated_at timestamptz, email text PRIMARY KEY, b boolean, last_reason text,
  state text, u uuid, n numeric(12,2), attempts integer, d date, ta text[], j jsonb);
INSERT INTO inbound (email,state,attempts,created_at,updated_at,expires_at,last_reason,j,n,ta,b,u,d,tv) VALUES
 ('caio@exemplo.invalid','new',1,'2026-11-21 23:59:59+00',NULL,NULL,'falha "x" & <y>','[]',-0.01,NULL,NULL,'00000000-0000-0000-0000-000000000000','infinity',NULL),
 ('duda@exemplo.invalid','new',0,'2026-11-10 08:00:00+00',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,'z'),
 ('ana@exemplo.invalid','new',0,'2026-11-19 10:00:00+00','2026-11-19 10:00:01+00',NULL,NULL,'{"a":"ç","b":1}',12.50,'{"x y",NULL}',true,'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11','2026-11-19','outro vetor'),
 ('bia@exemplo.invalid','sent',3,'2026-11-18 00:00:00+00','2026-11-18 00:00:00.123456+00','2026-11-20 00:00:00+00','',NULL,NULL,'{}',false,NULL,NULL,NULL);
CREATE TABLE nopk (v integer, k text);
INSERT INTO nopk VALUES (2,NULL),(NULL,'b'),(1,'a'),(1,'a');
CREATE TABLE multi (c text, b text, a int, PRIMARY KEY (b, a));
INSERT INTO multi VALUES ('dois','x',2),(NULL,'y',1),('um','x',1);
CREATE TABLE vazia (criado_em timestamptz, id bigint PRIMARY KEY);
