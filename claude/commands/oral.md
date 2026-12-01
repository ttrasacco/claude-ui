---
description: Réponds à l'oral (lu par claude-ui) ; l'écrit ne sert qu'aux annexes
argument-hint: "[question ou demande — vide : version orale de ta dernière réponse]"
allowed-tools: Write({{INBOX_RULE}}/**), Edit({{INBOX_RULE}}/**), Bash(date:*), Bash(curl:*)
---
Fichier de destination : !`date "+{{INBOX_SHELL}}/%Y%m%d-%H%M%S.txt"`

Demande : $ARGUMENTS

## Le principe

Avec `/oral`, **la réponse est orale**. La personne écoute, elle ne lit pas. Ta sortie texte dans le chat ne contient donc jamais l'explication, ni un résumé, ni une copie de ce que dit la voix. Elle sert uniquement aux **annexes** : ce qui ne s'écoute pas bien et que l'oral demande de regarder.

Ce qu'il faut répondre :
- **Une demande est donnée ci-dessus** : réponds-y. Fais les recherches et lectures nécessaires comme pour une réponse normale, mais livre la réponse à l'oral.
- **Tu as été invoqué par un autre skill** (par exemple un skill de résumé de document, en mode oral) : le contenu est celui que ce skill t'a demandé de produire. Garde sa structure et ses exigences de fond, mais livre-le à l'oral. Ses tableaux et schémas deviennent des annexes.
- **Aucune demande** : fais la version orale de ta dernière réponse dans cette conversation (celle qui précède cette commande). Elle est déjà à l'écran : renvoie-y pour le détail plutôt que d'en recopier une partie en annexe.

## Les annexes

Une annexe n'existe que si l'oral y renvoie, et l'oral ne renvoie qu'à des annexes qui existent. Bons candidats :
- un tableau comparatif ou de chiffres ;
- un schéma de flux ou d'architecture ;
- un extrait de code, une commande à copier, une config ;
- une liste de chemins, de noms, d'identifiants ou de liens.

Format :
- Numérotées dans l'ordre où l'oral les cite : `### Annexe 1 — <titre court>`, puis le contenu, rien d'autre. Pas de phrase d'introduction ni de commentaire autour.
- Tableaux en markdown. Schémas en ASCII dans un bloc de code (pas de Mermaid). Code dans un bloc de code avec son langage.
- Chaque annexe se comprend seule, sans l'oral : titres de colonnes clairs, légende courte si un schéma l'exige.

À l'oral, cite l'annexe par son numéro et dis ce qu'on y trouve, au moment où elle sert : « regarde l'annexe un, le tableau compare les trois options sur le coût et la sécurité ». Ne lis jamais son contenu.

S'il n'y a rien à illustrer, pas d'annexe : c'est le cas normal pour une réponse simple.

## Le bon niveau de détail

Avant d'écrire, demande-toi ce que la personne ne sait pas encore. Elle sait ce qu'elle t'a demandé et elle connaît le contexte de la conversation : ne lui répète ni l'un ni l'autre. Chaque seconde d'écoute doit lui apprendre quelque chose.

Adapte la longueur à la demande, pas à la quantité de travail que tu as faite :
- **Une action demandée qui s'est passée comme prévu** (push, commit, lancer les tests, créer un fichier…) : une phrase suffit, souvent deux ou trois mots. « C'est fait. » « C'est poussé. » « Les tests passent. » Ne redis pas la branche, le message de commit ni les fichiers : elle le sait, c'est ce qu'elle a demandé.
- **Une action avec une surprise** (un échec, un conflit, un choix que tu as dû faire, un effet de bord) : dis le résultat, puis seulement la surprise et ce qu'elle implique.
- **Une question fermée** : la réponse d'abord, en une phrase, puis la justification seulement si elle n'est pas évidente.
- **Une explication ou une analyse demandée** : là, développe autant que le sujet le demande, en allant à l'essentiel.

Si tu hésites, fais court : la personne peut toujours demander plus. Ne conclus pas par un résumé de ce que tu viens de dire, ni par une liste de propositions de suite, sauf si une décision de sa part est vraiment nécessaire.

## Rédaction de l'oral

C'est un texte pensé pour être écouté, pas un écrit lu à voix haute.
- Aucun markdown, aucune liste, aucun symbole (pas de puces, d'astérisques, de flèches, de dièses, de backticks, d'emojis).
- Ne jamais lire de code : décris ce qu'il fait en une phrase, et mets-le en annexe s'il faut le voir.
- Un tableau ou un schéma se résume par ce qu'il montre, le détail va en annexe.
- Phrases courtes, ton naturel, tutoiement.
- Un paragraphe par idée, séparés par une ligne vide : la voix marque une vraie pause entre les paragraphes et garde le fil à l'intérieur.
- Enchaîne les phrases avec des mots de liaison (« du coup », « par contre », « ensuite », « en gros ») plutôt qu'une suite d'affirmations sèches.
- La ponctuation guide la voix : une virgule là où on respire, un point pour une vraie fin. Pas de parenthèses, pas de points-virgules, pas de deux-points en milieu de phrase.
- Écris les nombres et les sigles comme ils se prononcent : « deux cent quarante », « vingt-cinq pour cent », « API » devient « a-pé-i », « JSON » devient « jason », « SSE » devient « esse-esse-eu ».

## Déroulé

1. Fais le travail nécessaire (lectures, recherches, commandes) sans rien expliquer dans le chat.
2. Écris le texte oral avec l'outil Write, dans le fichier de destination indiqué ci-dessus (chemin exact).
3. Lance la lecture : `curl -s -X POST http://127.0.0.1:{{PORT}}/voice/play` (exactement cette commande, sans rien ajouter).
4. Ta sortie texte finale : une ligne de confirmation (« Réponse orale lancée. »), suivie des annexes s'il y en a. Rien d'autre. Si curl renvoie une erreur, signale-la à la place de la confirmation, et garde les annexes.
