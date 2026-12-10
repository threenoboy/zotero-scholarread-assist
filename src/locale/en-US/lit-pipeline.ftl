# ScholarRead Assist localization (English)
# Contract: section header and menu labels use the .label attribute form
#           (XUL menu/menuitem read the label attribute, not textContent);
#           placeholders use .placeholder. Do not mix.
lit-explain-header =
    .label = ScholarRead Assist
# Top-level plugin submenu label (Tools / context menu aggregate entry)
lit-menu-root =
    .label = ScholarRead Assist
# Context menu: single-item actions only.
lit-menu-summarize =
    .label = Generate AI digest
lit-menu-translate =
    .label = Translate title / abstract
lit-menu-tag =
    .label = Tag keywords
lit-menu-batch-tag =
    .label = Batch tag untagged items
lit-menu-group-tag =
    .label = Group: untagged by keywords
lit-menu-group-translate =
    .label = Group: untranslated title/abstract
lit-menu-group-digest =
    .label = Group: no AI digest
lit-menu-group-human-note =
    .label = Group: no human note
lit-menu-group-all =
    .label = Group: reconcile all special groups
lit-menu-group-journal =
    .label = Group: by journal (threshold)
lit-menu-tag-merge =
    .label = Merge tags (LLM synonym groups)
lit-menu-watch =
    .label = Import journal RSS / arXiv feeds
lit-menu-watch-recent =
    .label = Journal feeds · recent
lit-menu-watch-full =
    .label = Journal feeds · backfill history (Crossref)
lit-menu-tree-build =
    .label = Build topic tree by rules
lit-menu-tree-judge =
    .label = AI-judge node membership
lit-menu-tree-summary =
    .label = Regenerate node summary
lit-menu-tree-keywords =
    .label = Refresh node keywords
lit-menu-tree-judge-all =
    .label = AI-judge whole-tree membership (global)
lit-menu-tree-summary-all =
    .label = Regenerate summaries for whole tree (global)
lit-menu-tree-keywords-all =
    .label = Refresh keywords for whole tree (global)
lit-menu-dataset-build =
    .label = Maintain knowledge-base dataset (export source + chunks)
lit-area-chat = ScholarRead Assist · AI Chat
lit-area-progress = ScholarRead Assist · Progress

lit-mode-chat = Chat
lit-mode-paper = Paper
lit-mode-library = Library
lit-mode-wiki = Wiki
lit-new-chat = New chat
lit-send = Send
lit-placeholder =
    .placeholder = Ask something…
lit-thinking = Thinking…
lit-offline = Cloud model request failed: check network or the model endpoint/key in settings.
lit-hint-chat = General chat: no literature material is attached.
lit-hint-paper = Selected paper: answers based on abstract, digest and full text.
lit-hint-library = Search the whole library (or current collection) with citations.
lit-hint-wiki = Enter a term / concept / principle; fetches public sources and writes an encyclopedia-style intro.
lit-evidence = Sources
lit-act-summarize = Digest this paper
lit-act-translate = Translate this paper
lit-act-tag-kw = Tag keywords
