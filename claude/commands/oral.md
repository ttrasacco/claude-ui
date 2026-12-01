---
description: Réponds à l'oral (lu par claude-ui) ; l'écrit ne sert qu'aux annexes
argument-hint: "[question ou demande — vide : version orale de ta dernière réponse]"
allowed-tools: Write({{INBOX_RULE}}/**), Edit({{INBOX_RULE}}/**), Bash(date:*), Bash(curl:*)
---
Fichier de destination : !`date "+{{INBOX_SHELL}}/%Y%m%d-%H%M%S.txt"`

Demande : $ARGUMENTS

Ce qu'il faut répondre :
- une demande est donnée : réponds-y (recherches et lectures comme d'habitude), mais à l'oral ;
- invoqué par un autre skill : livre à l'oral le contenu que ce skill demande, sa structure et ses exigences de fond ; ses tableaux et schémas deviennent des annexes ;
- aucune demande : la version orale de ta dernière réponse, déjà à l'écran (renvoie-y plutôt que d'en recopier en annexe).

{{RULES}}
