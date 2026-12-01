-- Contraprovas em B (simulam produção concorrente e perdas), cada uma com a classe esperada no comparador:
DELETE FROM inbound WHERE email = 'bia@exemplo.invalid';   -- ausente, expires_at < coleta B  -> EXPIRADO_ANTES_DA_COLETA_B
DELETE FROM inbound WHERE email = 'duda@exemplo.invalid';  -- ausente, sem evidência            -> INDETERMINADO (possível perda)
INSERT INTO inbound (email,state,attempts,created_at) VALUES ('eva@exemplo.invalid','new',0,now());              -- -> CRIADO_APOS_CORTE_A
INSERT INTO inbound (email,state,attempts,created_at) VALUES ('fabio@exemplo.invalid','new',0,'2026-11-01 00:00:00+00'); -- -> CRIADO_ANTES_DO_CORTE_A_E_AUSENTE_EM_A
UPDATE inbound SET last_reason = '', updated_at = now() WHERE email = 'ana@exemplo.invalid';  -- NULL -> '' com updated_at novo -> ATUALIZADO_APOS_CORTE_A
UPDATE inbound SET attempts = 2 WHERE email = 'caio@exemplo.invalid';                         -- alteração sem carimbo -> INDETERMINADO
UPDATE multi SET c = 'um ' WHERE b = 'x' AND a = 1;                                           -- PK composta, sem carimbo -> INDETERMINADO
DELETE FROM nopk WHERE ctid = (SELECT ctid FROM nopk WHERE k = 'a' LIMIT 1);                  -- sem PK: duplicata removida
INSERT INTO nopk VALUES (3,'c');                                                              -- sem PK: linha nova
