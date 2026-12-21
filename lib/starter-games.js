import { insert, tx } from './db.js';
import { KINDS } from './catalog.js';

// name, platforms, categories ("kind" or "kind:Label"). Icons are in public/games, named like the page address.
export const GAMES = [
  ['Roblox', '', 'currency:Robux,accounts,items:In-game items'],
  ['Fortnite', 'PC,PlayStation,Xbox,Switch,Mobile', 'accounts,currency:V-Bucks'],
  ['Discord', '', 'topups:Nitro,boosting:Boosts'],
  ['Minecraft', 'Java,Bedrock', 'currency:DonutSMP,accounts,giftcards'],
  ['GTA V Online', 'PC,PlayStation,Xbox', 'currency:GTA dollars,accounts,boosting'],
  ['Counter-Strike 2', 'PC', 'items:Skins,accounts,boosting'],
  ['Valorant', 'NA,EU,APAC', 'accounts,currency:Points,boosting'],
  ['League of Legends', 'EUW,EUNE,NA', 'accounts,currency:RP,boosting'],
  ['Old School RuneScape', '', 'currency:Gold,items:In-game items,accounts,boosting:Leveling'],
  ['World of Warcraft', 'US,EU', 'currency:Gold,items:In-game items,boosting,topups:Game time'],
  ['EA Sports FC', 'PC,PlayStation,Xbox', 'currency:Coins,accounts,boosting'],
  ['Rocket League', 'PC,PlayStation,Xbox,Switch', 'currency:Credits,items:In-game items,accounts,boosting'],
  ['Genshin Impact', 'America,Europe,Asia', 'accounts,topups:Crystals'],
  ['Clash of Clans', '', 'accounts,topups:Gems'],
  ['Steam', '', 'giftcards,accounts'],
];

export function addGames() {
  tx(() => GAMES.forEach(([name, platforms, kinds], i) => {
    const id = insert('games', { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, platforms, sort: i });
    for (const k of kinds.split(',')) { const [kind, label] = k.split(':'); insert('game_kinds', { game_id: id, kind, label: label || KINDS[kind].name }); }
  }));
}
