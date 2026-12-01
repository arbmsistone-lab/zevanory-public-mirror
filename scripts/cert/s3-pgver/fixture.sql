-- Fixture sintética (sem dados reais) com todos os tipos de coluna presentes nos bancos ZEVANORY (inventário S3 de 01/12/2026).
-- Usada só para certificar que a assinatura homologada (S3-assinatura-tabela.sql) dá o mesmo resultado no PostgreSQL 17 e no 18.
SET TimeZone = 'America/Sao_Paulo';
CREATE TABLE tipos (
  id bigint, b boolean, ch character(5), d date, i integer, ia integer[], j jsonb, n numeric, n2 numeric(12,2),
  s smallint, t text, ta text[], ts timestamp with time zone, u uuid, tv tsvector);
INSERT INTO tipos VALUES
 (1, true, 'ab', '2026-11-19', 2147483647, '{1,2,NULL,-3}', '{"b": [1, 2.50, {"z": null, "a": "ç"}], "a": true, "n": 1e3}', 123456789012345678901234567890.000100, 12.5, -32768, 'Olá, "mundo" \ tab	fim', '{"a b",NULL,"çã","x,y"}', '2026-11-29 20:24:34.744281-03', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', 'gato cachorro'),
 (2, false, NULL, '0001-01-01', -1, '{}', '[]', 'NaN', -0.01, 0, '', '{}', '2000-02-29 23:59:59.999999+00', NULL, NULL),
 (3, NULL, 'abcde', 'infinity', NULL, NULL, 'null', 0.1, NULL, NULL, E'linha1\nlinha2\r', NULL, 'infinity', '00000000-0000-0000-0000-000000000000', ''),
 (4, true, ' ', '2026-02-28', 0, '{{1,2},{3,4}}', '{"x": "é😀", "num": 1.0000000000000000001}', -1.5e-10, 9999999999.99, 1, '😀 emoji', '{""}', '1970-01-01 00:00:00+00', 'FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF', 'a:1 b:2');
CREATE TABLE vazia (k text, v jsonb);
CREATE SCHEMA outro;
CREATE TABLE outro.mae (id int, x text) PARTITION BY RANGE (id);
CREATE TABLE outro.p1 PARTITION OF outro.mae FOR VALUES FROM (0) TO (10);
INSERT INTO outro.mae VALUES (1,'um'),(2,NULL);
