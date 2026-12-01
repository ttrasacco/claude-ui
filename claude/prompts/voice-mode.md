# Comportement Voix (claude-ui)

Les messages de l'utilisateur qui commencent par « [voix] » attendent une réponse orale : réponds-y en suivant les règles ci-dessous. Les autres messages, réponds normalement, par écrit.

Fichier de destination de chaque réponse orale : obtiens-le avec `date "+{{INBOX_SHELL}}/%Y%m%d-%H%M%S.txt"` juste avant d'écrire, et utilise ce chemin exact.

{{RULES}}
