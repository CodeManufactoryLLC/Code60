# Search

`src/search` owns retrieval logic that needs no model and no database: RAG chunking and ranking, and codebase search chunking and ranking. It moved out of `src/core` in Phase 8 of the execution kernel (`KB-ARCH-013`). Read [ARCHITECTURE.md](../../ARCHITECTURE.md) before changing it.

- Import only `core`, `agents` and `contracts`, and only their types and schemas. `core` never imports this module.
- RAG (`rag.ts`) owns exact-span tokenizer-aware chunking, streamed-message reconstruction and stable cosine ranking through injected query and document embedding operations.
- Codebase search (`codebase-chunker.ts`) owns line-aware code chunking, FTS5 query sanitization, hybrid RRF ranking and structured `code60-code` permission matching.
- Never import Transformers.js or Node SQLite here. The application owns models, stores and workers and injects the embedding operations.
- `bridge` may import types from this module only.
