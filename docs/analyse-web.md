# Analyse Transglass (index.html -> relais MQTT -> glasses.html)

Date : 2026-12-06. Test : `node tests/flow.test.js` (Node 22, sans dépendance, 0 échec après correctifs).

## Ce qui a été testé (réellement exécuté)
Les vraies pages `index.html` et `glasses.html` + le vrai `mqtt.min.js` tournent dans des contextes `vm` (DOM minimal simulé), reliés par un mini broker MQTT 3.1.1 sur WebSocket local (le réseau du bac à sable bloque broker.hivemq.com). Gemini est simulé (messages `serverContent`).
- Jeton aléatoire 32 hex créé et conservé ; lien `.../glasses.html?t=<jeton>` affiché par index.html (zone `#gl`).
- Publication `{"o":"texte"}` puis `{"n":1}` sur `traduc/<jeton>` ; glasses.html affiche, mauvais jeton / sans jeton = rien reçu.
- Historique `localStorage.gh` (id, nom daté, texte), touches ↑↓←→/Entrée (liste, fiche, suppression en 2 temps).
- Coupure du broker : reconnexion automatique + réabonnement (mqtt.js, 1 s).
- Statique : aucune ressource externe dans les 3 pages ; meta `mrbd-web-app-capable` et 600x600 présents dans glasses.html et live.html.

## Bugs corrigés (1 commit chacun, glasses.html sauf mention)
1. Message MQTT non-JSON : `JSON.parse` levait une exception non rattrapée dans le gestionnaire mqtt.js. Ignoré désormais.
2. Défilement : chaque sous-titre appelait `live()` qui remettait `up=0` et ramenait en bas, annulant le ↑ de l'utilisateur. Corrigé (confirmé échec avant / OK après).
3. Jeton `?t=` non validé : `?t=%23` s'abonnait à `traduc/#` donc à tous les flux du broker. Validation `/^[0-9a-f]{32}$/`.
4. Historique : une séance supprimée était recréée (texte complet) au message suivant ; écriture `localStorage` sans try/catch (quota = exception dans le flux). Corrigés.
5. Relais injoignable : l'écran restait sur « Connexion… » sans explication. glasses.html affiche « Relais injoignable, nouvel essai… » ; index.html passe le lien en rouge (index.html + glasses.html).

## Constats non corrigés
- Confidentialité : broker public sans ACL. Le jeton ne protège que contre la devinette : quiconque s'abonne à `traduc/#` lit TOUTES les traductions en clair. Seul un broker privé règle cela (voir plus bas). Priorité haute si contenu d'affaires.
- Livraison QoS 0 sans rétention : ce qui est dit pendant que les lunettes sont déconnectées est perdu (acceptable pour du direct ; l'historique n'a que ce qui est reçu).
- Après reconnexion MQTT, `live()` est rappelé : retour à l'écran direct si on lisait l'historique (mineur).
- index.html : pas de `ctx.resume()` ; sur iOS la lecture de la voix traduite peut rester muette si l'AudioContext est suspendu. Non testable ici.
- Nom du modèle `gemini-3.5-live-translate-preview` et champ `translationConfig` dans `generationConfig` : non vérifiables hors ligne ; une erreur ferait fermer le WebSocket (message « Fermé <code> » affiché).
- Clé API : stockée en clair dans localStorage de l'iPhone et passée dans l'URL du WebSocket (norme Gemini Live). Pas de clé dans les dépôts (vérifié). live.html : `W()` sans try/catch (même quota) et mic indisponible sur les lunettes, déjà signalé à l'écran.
- Titre/tailles : glasses.html fixe 600x600 en CSS ; vérifié par le source uniquement.

## Compatibilité Chine
- Les pages elles-mêmes sont sûres : mqtt.js embarqué, pas de CDN, pas de police web. Hébergement GitHub Pages : accès variable en Chine (parfois lent) ; une copie sur un domaine hors GFW (Cloudflare Pages/VPS) est plus fiable.
- Deux dépendances réseau externes : `wss://broker.hivemq.com:8884` (relais) et `wss://generativelanguage.googleapis.com` (Gemini, côté iPhone). Gemini est bloqué sans VPN/tunnel : l'iPhone en aura de toute façon besoin. HiveMQ n'est pas connu comme bloqué mais c'est un serveur public partagé, sans garantie de débit/latence depuis la Chine (non testé ici : réseau du bac à sable bloqué).

| Option | Atouts | Limites |
|---|---|---|
| A. Mosquitto/EMQX perso sur VPS (HK, Tokyo ou Singapour) + Caddy en wss :443, user/mot de passe et ACL par jeton | Garde mqtt.js et le code actuel (1 ligne d'URL) ; vie privée réelle ; ~4-6 EUR/mois | Domaine + TLS + maintenance ; VPS à choisir selon la latence réelle depuis la Chine |
| B. Relais Cloudflare Worker + Durable Object (WebSocket natif, jeton = salle) | Gratuit/quasi, wss :443, pas de serveur, le code client devient plus petit (plus de mqtt.min.js, -345 Ko) ; privé | Accessibilité de Cloudflare variable en Chine, domaine perso conseillé (workers.dev parfois bloqué) ; ~40 lignes de Worker à écrire |
| C. WebRTC pair à pair | Aucun serveur de données | Signalisation + STUN/TURN indispensables (STUN Google bloqué), NAT mobile chinois : le moins fiable ici |

Recommandation : B si tu veux le plus simple et gratuit (je peux le coder et le tester avec le même harnais), A si tu veux rester sur MQTT. Dans les deux cas, ne plus utiliser un broker public pour du contenu d'affaires.

## NON testé (limites)
- Le vrai navigateur des lunettes (Meta Ray-Ban Display) : rendu 600x600, effet réel de `mrbd-web-app-capable`, événements clavier du Neural Band / bande (cible `window` supposée), persistance localStorage, polices.
- Le vrai broker HiveMQ en wss (réseau bloqué ici) ; débit/latence depuis la Chine.
- Le vrai service Gemini Live (clé, nom du modèle, transcriptions) et le micro/AudioWorklet réels de l'iPhone Safari.
- Dans le harnais, mqtt.js tourne avec un `Worker` factice (timers de keepalive inactifs) ; la reconnexion a été testée, pas le ping 60 s.
