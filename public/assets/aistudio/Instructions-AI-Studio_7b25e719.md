# À donner à Google AI Studio

Envoie une étape à la fois et teste avant de passer à la suivante.

## Étape 0 : installer la correction

```
Remplace le contenu de src/utils/series.ts, src/components/SeriesModal.tsx et server.ts par les fichiers que je fournis, sans rien réécrire ni résumer. Vérifie ensuite que le projet compile.
```

## Règle à coller au début de chaque étape

```
Ne casse aucune fonction existante. Garde les tags [Saison N], [VF], [VOSTFR], [OAV], [Films] et la logique de src/utils/series.ts. Pense d'abord au mobile. Dis-moi quels fichiers tu as modifiés.
```

## Étape 1 : corriger un import

```
Ajoute pour le propriétaire un écran qui permet de sélectionner plusieurs épisodes et de changer en une fois leur série, saison, version et numéro. Quand je colle des liens sans titre (Sibnet, Sendvid...), demande le nom de la série, la saison, la version et le premier numéro.
```

## Étape 2 : plusieurs lecteurs par épisode

```
Permets d'attacher plusieurs liens au même épisode (Lecteur 1, Lecteur 2...). Affiche un menu pour changer de lecteur et retiens le dernier choix.
```

## Étape 3 : liens en panne

```
Ajoute un bouton "Signaler un problème" sur le lecteur et un bouton "Ouvrir dans un nouvel onglet". Montre au propriétaire la liste des épisodes signalés.
```

## Étape 4 : page de visionnage

```
Sous la vidéo : menus Saison, Version, Épisode et Lecteur, boutons Précédent et Suivant, sans fenêtre publicitaire. Chaque épisode doit avoir sa propre adresse, pour que le bouton Retour et le partage fonctionnent.
```

## Étape 5 : vitesse et propreté

```
Charge les lecteurs PDF, Office et archives seulement quand on les ouvre (React.lazy). Ensuite, découpe VaultDashboard.tsx et server.ts en fichiers plus petits, sans changer le comportement.
```
