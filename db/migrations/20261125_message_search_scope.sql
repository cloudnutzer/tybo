-- Optionale Prompt-Suche über eigene Chats (Issue #829). Rein ergänzend:
-- Einzelchat-Funktionen und ihre Signaturen bleiben für ältere Bots erhalten.
-- NULL und leere Listen erlauben niemals eine Suche über alle Chats.
BEGIN;

CREATE OR REPLACE FUNCTION public.match_messages_in_chats_checked(
  p_provider text,
  p_model text,
  query_embedding vector(1536),
  filter_chat_ids text[] DEFAULT NULL,
  match_threshold float DEFAULT 0.7,
  match_count int DEFAULT 5
)
RETURNS TABLE (id bigint, content text, role text, chat_id text, created_at timestamptz, similarity float, chunk_index int, content_length int, topic_id bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public
AS $$
DECLARE
  k text := p_provider || ':' || p_model;
  n int := greatest(1, least(match_count, 200));
  chunk_threshold float := match_threshold - 0.15;
BEGIN
  IF coalesce(cardinality(filter_chat_ids), 0) = 0
     OR public.embedding_current_key() IS DISTINCT FROM k THEN
    RETURN;
  END IF;
  RETURN QUERY
  WITH hits AS (
    -- Filter und Grenzen wie match_messages_checked plus Abschnittssuche.
    (SELECT m.id AS mid, left(m.content, 8000) AS body, m.role AS r,
            m.chat_id AS cid, m.created_at AS at,
            1 - (m.embedding <=> query_embedding) AS sim, NULL::int AS idx,
            length(m.content) AS len, m.topic_id AS tid
     FROM public.messages m
     WHERE m.embedding IS NOT NULL AND m.embedding_model = k
       AND m.chat_id = ANY(filter_chat_ids)
       AND 1 - (m.embedding <=> query_embedding) > match_threshold
     ORDER BY m.embedding <=> query_embedding
     LIMIT n)
    UNION ALL
    (SELECT c.message_id, c.content, m.role, m.chat_id, m.created_at,
            1 - (c.embedding <=> query_embedding), c.chunk_index,
            length(m.content), m.topic_id
     FROM public.message_chunks c
     JOIN public.messages m ON m.id = c.message_id
     WHERE c.embedding IS NOT NULL AND c.embedding_model = k
       AND c.chat_id = ANY(filter_chat_ids)
       AND (m.metadata->>'display_only') IS DISTINCT FROM 'true'
       AND 1 - (c.embedding <=> query_embedding) > chunk_threshold
     ORDER BY c.embedding <=> query_embedding
     LIMIT n * 4)
  ), best AS (
    SELECT DISTINCT ON (h.mid) h.* FROM hits h ORDER BY h.mid, h.sim DESC
  )
  SELECT b.mid, b.body, b.r, b.cid, b.at, b.sim, b.idx, b.len, b.tid
  FROM best b ORDER BY b.sim DESC LIMIT n;
END $$;

-- Wörter und Maskierung kommen aus message-search.ts. Alle Filter und der
-- Rang liegen vor dem Limit, ohne Kandidatenmenge mal Zahl der Chats und
-- ohne Chatlisten in einer GET-URL. Vektoren werden nie ausgeliefert.
CREATE OR REPLACE FUNCTION public.search_messages_in_chats(
  p_chat_ids text[] DEFAULT NULL,
  p_terms text[] DEFAULT '{}',
  p_pattern text DEFAULT '',
  p_min_terms int DEFAULT 1,
  p_exclude_ids text[] DEFAULT '{}',
  p_limit int DEFAULT 5
)
RETURNS TABLE (id bigint, content text, role text, chat_id text, created_at timestamptz, metadata jsonb, topic_id bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public
AS $$
  SELECT m.id, m.content, m.role, m.chat_id, m.created_at, m.metadata, m.topic_id
  FROM public.messages m
  CROSS JOIN LATERAL (
    SELECT count(*) AS score FROM unnest(p_terms) AS term
    WHERE m.content ILIKE '%' || term || '%'
  ) ranked
  WHERE m.chat_id = ANY(p_chat_ids)
    AND (m.metadata->>'display_only') IS DISTINCT FROM 'true'
    AND (m.metadata->>'job_report') IS NULL
    AND NOT (m.id::text = ANY(coalesce(p_exclude_ids, '{}'::text[])))
    AND CASE WHEN coalesce(cardinality(p_terms), 0) = 0
      THEN m.content ILIKE p_pattern
      ELSE ranked.score >= least(greatest(1, least(p_min_terms, 2)), cardinality(p_terms)) END
  ORDER BY ranked.score DESC, m.created_at DESC, m.id DESC
  LIMIT greatest(1, least(p_limit, 200));
$$;

REVOKE ALL ON FUNCTION public.match_messages_in_chats_checked(text, text, vector, text[], float, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_messages_in_chats_checked(text, text, vector, text[], float, int) TO service_role;
REVOKE ALL ON FUNCTION public.search_messages_in_chats(text[], text[], text, int, text[], int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_messages_in_chats(text[], text[], text, int, text[], int) TO service_role;

COMMIT;
