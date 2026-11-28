-- Rangfolge der Fakten für den Prompt in der Datenbank rechnen (Issue #742).
--
-- Passen beim Start einer Session nicht alle Fakten ins Budget, ordnet der Bot
-- sie nach Ähnlichkeit zur Nachricht. Bisher holte er dafür über
-- embedding_fact_vectors die Vektoren aller Fakten (rund 19 KB je Fakt) und
-- rechnete selbst. Diese Funktion rechnet in der Datenbank und gibt je Fakt nur
-- id und Ähnlichkeit zurück.
--
-- Dieselben Filter wie embedding_fact_vectors: nur ohne Umstellung des
-- Anbieters, nur Vektoren desselben Modells, keine archivierten Fakten. Ohne
-- Schwelle und ohne Obergrenze, anders als match_facts_checked: Die Auswahl im
-- Prompt braucht alle Fakten mit Vektor. Ohne Sortierung: Der Bot ordnet
-- selbst und behält bei Gleichstand die gespeicherte Reihenfolge.
--
-- Ein Nullvektor hat keine Richtung, pgvector liefert dafür NaN. Der Bot
-- zählte ihn bisher mit Ähnlichkeit 0, das bleibt so.
--
-- pgvector rechnet mit vier Byte je Zahl, der Bot rechnete mit acht. Die
-- Ähnlichkeit weicht darum ab der siebten Stelle ab; bei zwei fast gleich
-- ähnlichen Fakten kann an der Grenze des Budgets der andere gewinnen.

CREATE OR REPLACE FUNCTION public.embedding_fact_similarities(
  p_provider text,
  p_model text,
  query_embedding vector(1536)
)
RETURNS TABLE (id bigint, similarity float)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  k text := p_provider || ':' || p_model;
BEGIN
  IF public.embedding_current_key() IS DISTINCT FROM k THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT m.id, coalesce(nullif(1 - (m.embedding <=> query_embedding), 'NaN'::float), 0::float) AS similarity
  FROM public.memory m
  WHERE m.type = 'fact' AND m.archived_at IS NULL AND m.embedding IS NOT NULL AND m.embedding_model = k;
END $$;

REVOKE ALL ON FUNCTION public.embedding_fact_similarities(text, text, vector) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.embedding_fact_similarities(text, text, vector) TO service_role;
