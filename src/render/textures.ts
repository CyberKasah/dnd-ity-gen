import { createNoise2D } from 'simplex-noise';
import { RNG } from '../core/rng';
import { resolveEffectiveBiome } from './atmosphere';
import type {
  BiomePreset,
  CityConfig,
  DirtTextureId,
  FloorMaterial,
  GroundTextureId,
} from '../types';

export interface BiomePalette {
  id: BiomePreset;
  label: string;
  defaultGround: Exclude<GroundTextureId, 'auto'>;
  defaultGroundAlt: Exclude<GroundTextureId, 'auto'>;
  defaultDirt: Exclude<DirtTextureId, 'auto'>;
  defaultDirtRock: Exclude<DirtTextureId, 'auto'>;
  fallbackGroundHex: string;
  fallbackDirtHex: string;
  isWinter: boolean;
  isCorrupted: boolean;
  isSwamp: boolean;
  waterDeep: string;
  waterMid: string;
  waterShallow: string;
  waterShoreFoam: string;
  waterOutline: string;
  bankFill: string;
  bankStroke: string;
  cobbleBase: string;
  cobbleStoneRGB: [number, number, number];
  cobbleCreviceTint: string;
  vergeColor: string;
  kerbColor: string;
  treeBase: [string, string, string];
  treeMid: [string, string];
  treeHighlight: string;
  treeOutline: string;
  bushDark: string;
  bushMid: string;
  bushHighlight: string;
  parkLawnTint: string;
  farmWheat: string;
  farmPlowed: string;
  farmPasture: string;
  roofFrostAlpha: number;
  glazeTop: string;
  glazeBottom: string;
}

export const BIOME_PALETTES: Record<BiomePreset, BiomePalette> = {
  summer: {
    id: 'summer',
    label: 'Лето (сочный луг)',
    defaultGround: 'Grass_normal',
    defaultGroundAlt: 'Grass_lighted',
    defaultDirt: 'dirt_normal',
    defaultDirtRock: 'dirt_desatured_rocks',
    fallbackGroundHex: '#4c682c',
    fallbackDirtHex: '#c39264',
    isWinter: false,
    isCorrupted: false,
    isSwamp: false,
    waterDeep: '#1d667e',
    waterMid: 'rgba(22, 92, 122, 0.44)',
    waterShallow: 'rgba(116, 204, 206, 0.48)',
    waterShoreFoam: 'rgba(226, 246, 244, 0.50)',
    waterOutline: '#20383a',
    bankFill: '#c7b488',
    bankStroke: 'rgba(72, 60, 42, 0.34)',
    cobbleBase: '#7c7364',
    cobbleStoneRGB: [194, 186, 170],
    cobbleCreviceTint: 'rgba(78, 112, 48, 0.34)',
    vergeColor: 'rgba(112, 92, 62, 0.36)',
    kerbColor: '#4a4136',
    treeBase: ['#2f562e', '#386332', '#294c2a'],
    treeMid: ['#4c803b', '#5a8f42'],
    treeHighlight: 'rgba(164, 208, 108, 0.46)',
    treeOutline: '#1a3219',
    bushDark: '#2c5828',
    bushMid: '#4e883c',
    bushHighlight: 'rgba(154, 204, 102, 0.50)',
    parkLawnTint: 'rgba(98, 146, 56, 0.22)',
    farmWheat: '#bda658',
    farmPlowed: '#7a5c3f',
    farmPasture: '#6e8c48',
    roofFrostAlpha: 0,
    glazeTop: 'rgba(255, 246, 218, 0.045)',
    glazeBottom: 'rgba(18, 28, 22, 0.055)',
  },
  northern: {
    id: 'northern',
    label: 'Северный тракт (холодная трава)',
    defaultGround: 'Grass_bluetint',
    defaultGroundAlt: 'Grass_darked',
    defaultDirt: 'dirt_desatured',
    defaultDirtRock: 'dirt_desatured_rocks',
    fallbackGroundHex: '#3e5a48',
    fallbackDirtHex: '#a57b54',
    isWinter: false,
    isCorrupted: false,
    isSwamp: false,
    waterDeep: '#1b536b',
    waterMid: 'rgba(20, 74, 100, 0.46)',
    waterShallow: 'rgba(96, 172, 186, 0.44)',
    waterShoreFoam: 'rgba(214, 238, 244, 0.48)',
    waterOutline: '#1b2f38',
    bankFill: '#aba38e',
    bankStroke: 'rgba(54, 58, 56, 0.38)',
    cobbleBase: '#6b6d6c',
    cobbleStoneRGB: [176, 180, 178],
    cobbleCreviceTint: 'rgba(62, 92, 74, 0.34)',
    vergeColor: 'rgba(84, 82, 72, 0.36)',
    kerbColor: '#3c4040',
    treeBase: ['#214539', '#295143', '#1c3b32'],
    treeMid: ['#386958', '#427562'],
    treeHighlight: 'rgba(130, 182, 158, 0.42)',
    treeOutline: '#132822',
    bushDark: '#234a3c',
    bushMid: '#3d705c',
    bushHighlight: 'rgba(124, 174, 150, 0.45)',
    parkLawnTint: 'rgba(72, 114, 92, 0.22)',
    farmWheat: '#a99a62',
    farmPlowed: '#665646',
    farmPasture: '#56755e',
    roofFrostAlpha: 0.06,
    glazeTop: 'rgba(218, 236, 248, 0.045)',
    glazeBottom: 'rgba(14, 22, 32, 0.065)',
  },
  steppe: {
    id: 'steppe',
    label: 'Сухая степь / Осень',
    defaultGround: 'Grass_desatured',
    defaultGroundAlt: 'Grass_swamp_lighted',
    defaultDirt: 'dirt_lighted',
    defaultDirtRock: 'dirt_lighted_rocks',
    fallbackGroundHex: '#536440',
    fallbackDirtHex: '#e1a873',
    isWinter: false,
    isCorrupted: false,
    isSwamp: false,
    waterDeep: '#256978',
    waterMid: 'rgba(32, 94, 110, 0.42)',
    waterShallow: 'rgba(130, 198, 194, 0.45)',
    waterShoreFoam: 'rgba(238, 242, 228, 0.48)',
    waterOutline: '#2c3d3a',
    bankFill: '#d8be8e',
    bankStroke: 'rgba(88, 68, 44, 0.34)',
    cobbleBase: '#877862',
    cobbleStoneRGB: [208, 192, 164],
    cobbleCreviceTint: 'rgba(134, 114, 68, 0.30)',
    vergeColor: 'rgba(148, 114, 74, 0.36)',
    kerbColor: '#544534',
    treeBase: ['#5e582c', '#745628', '#4c592e'],
    treeMid: ['#9a7636', '#b0863c'],
    treeHighlight: 'rgba(232, 194, 108, 0.46)',
    treeOutline: '#302718',
    bushDark: '#575229',
    bushMid: '#867838',
    bushHighlight: 'rgba(214, 186, 104, 0.48)',
    parkLawnTint: 'rgba(128, 134, 66, 0.22)',
    farmWheat: '#ccb25c',
    farmPlowed: '#856242',
    farmPasture: '#7d8750',
    roofFrostAlpha: 0,
    glazeTop: 'rgba(255, 232, 186, 0.055)',
    glazeBottom: 'rgba(38, 26, 14, 0.055)',
  },
  swamp: {
    id: 'swamp',
    label: 'Топи и болото',
    defaultGround: 'Grass_swamp_normal',
    defaultGroundAlt: 'Grass_swamp_dark',
    defaultDirt: 'dirt_claydarked',
    defaultDirtRock: 'dirt_clay',
    fallbackGroundHex: '#68642c',
    fallbackDirtHex: '#503327',
    isWinter: false,
    isCorrupted: false,
    isSwamp: true,
    waterDeep: '#2b4a42',
    waterMid: 'rgba(38, 68, 54, 0.50)',
    waterShallow: 'rgba(98, 128, 92, 0.46)',
    waterShoreFoam: 'rgba(182, 196, 158, 0.40)',
    waterOutline: '#1d2922',
    bankFill: '#7c6a50',
    bankStroke: 'rgba(42, 36, 26, 0.44)',
    cobbleBase: '#635c4e',
    cobbleStoneRGB: [158, 154, 136],
    cobbleCreviceTint: 'rgba(78, 94, 42, 0.44)',
    vergeColor: 'rgba(68, 52, 36, 0.42)',
    kerbColor: '#363128',
    treeBase: ['#344424', '#3f4c28', '#2a381e'],
    treeMid: ['#586634', '#667038'],
    treeHighlight: 'rgba(154, 166, 92, 0.40)',
    treeOutline: '#1a2112',
    bushDark: '#364523',
    bushMid: '#5c6934',
    bushHighlight: 'rgba(148, 162, 88, 0.42)',
    parkLawnTint: 'rgba(92, 102, 46, 0.24)',
    farmWheat: '#998848',
    farmPlowed: '#594230',
    farmPasture: '#696c38',
    roofFrostAlpha: 0,
    glazeTop: 'rgba(196, 206, 148, 0.04)',
    glazeBottom: 'rgba(18, 22, 12, 0.08)',
  },
  winter: {
    id: 'winter',
    label: 'Зима (заснеженный город)',
    defaultGround: 'snow_normal',
    defaultGroundAlt: 'snow_dark',
    defaultDirt: 'snow_super_dark',
    defaultDirtRock: 'dirt_overdesatured',
    fallbackGroundHex: '#e1e3e7',
    fallbackDirtHex: '#97a0af',
    isWinter: true,
    isCorrupted: false,
    isSwamp: false,
    waterDeep: '#264f6c',
    waterMid: 'rgba(34, 78, 110, 0.48)',
    waterShallow: 'rgba(146, 198, 224, 0.56)',
    waterShoreFoam: 'rgba(238, 246, 255, 0.78)',
    waterOutline: '#385266',
    bankFill: '#cfd7e3',
    bankStroke: 'rgba(98, 114, 134, 0.42)',
    cobbleBase: '#7c8490',
    cobbleStoneRGB: [188, 196, 206],
    cobbleCreviceTint: 'rgba(232, 240, 250, 0.46)',
    vergeColor: 'rgba(148, 160, 178, 0.42)',
    kerbColor: '#4c5664',
    treeBase: ['#213f3b', '#294c46', '#1c3633'],
    treeMid: ['#3b6660', '#c8d6e2'],
    treeHighlight: 'rgba(242, 248, 255, 0.82)',
    treeOutline: '#16282a',
    bushDark: '#2c4c47',
    bushMid: '#a9bccb',
    bushHighlight: 'rgba(240, 246, 255, 0.78)',
    parkLawnTint: 'rgba(196, 212, 230, 0.28)',
    farmWheat: '#cfd4dc',
    farmPlowed: '#8f99a8',
    farmPasture: '#d8dfe8',
    roofFrostAlpha: 0.46,
    glazeTop: 'rgba(220, 238, 255, 0.06)',
    glazeBottom: 'rgba(24, 38, 58, 0.06)',
  },
  corrupted: {
    id: 'corrupted',
    label: 'Проклятые земли (Скверна)',
    defaultGround: 'Grass_corrupted',
    defaultGroundAlt: 'Grass_overcorrupted',
    defaultDirt: 'dirt_corrupted',
    defaultDirtRock: 'dirt_overcorrupted',
    fallbackGroundHex: '#3f3363',
    fallbackDirtHex: '#646396',
    isWinter: false,
    isCorrupted: true,
    isSwamp: false,
    waterDeep: '#2e224e',
    waterMid: 'rgba(56, 36, 98, 0.50)',
    waterShallow: 'rgba(116, 86, 166, 0.46)',
    waterShoreFoam: 'rgba(202, 176, 242, 0.48)',
    waterOutline: '#1d1430',
    bankFill: '#6e6485',
    bankStroke: 'rgba(42, 32, 64, 0.46)',
    cobbleBase: '#514b5e',
    cobbleStoneRGB: [152, 146, 168],
    cobbleCreviceTint: 'rgba(110, 74, 164, 0.42)',
    vergeColor: 'rgba(68, 56, 94, 0.42)',
    kerbColor: '#2d263b',
    treeBase: ['#2b2342', '#362a52', '#231c36'],
    treeMid: ['#4e3b73', '#61488c'],
    treeHighlight: 'rgba(170, 134, 224, 0.44)',
    treeOutline: '#161124',
    bushDark: '#2e2445',
    bushMid: '#543f7a',
    bushHighlight: 'rgba(164, 128, 218, 0.45)',
    parkLawnTint: 'rgba(92, 66, 138, 0.26)',
    farmWheat: '#7b6c94',
    farmPlowed: '#4b4062',
    farmPasture: '#564778',
    roofFrostAlpha: 0,
    glazeTop: 'rgba(176, 140, 242, 0.05)',
    glazeBottom: 'rgba(16, 10, 28, 0.09)',
  },
};

export function getBiomePalette(biome?: BiomePreset): BiomePalette {
  return BIOME_PALETTES[biome ?? 'summer'] ?? BIOME_PALETTES.summer;
}

export interface TextureCatalogItem {
  id: string;
  group: 'grass' | 'dirt' | 'snow';
  label: string;
  url: string;
  /** Имя файла/папки при загрузке локальной папки C:\Users\bulba\Downloads\Textures */
  matchKey: string;
}

export const TEXTURE_CATALOG: TextureCatalogItem[] = [
  // Grass (10)
  { id: 'Grass_normal', group: 'grass', label: 'Трава: классическая (normal)', url: 'textures/Grass/Grass_normal/Grass_normal_up.webp', matchKey: 'grass_normal' },
  { id: 'Grass_lighted', group: 'grass', label: 'Трава: солнечная (lighted)', url: 'textures/Grass/Grass_lighted/Grass_lighted_up.webp', matchKey: 'grass_lighted' },
  { id: 'Grass_darked', group: 'grass', label: 'Трава: тёмный лес (darked)', url: 'textures/Grass/Grass_darked/Grass_darked_up.webp', matchKey: 'grass_darked' },
  { id: 'Grass_desatured', group: 'grass', label: 'Трава: приглушённая (desatured)', url: 'textures/Grass/Grass_desatured/Grass_desatured_up.webp', matchKey: 'grass_desatured' },
  { id: 'Grass_bluetint', group: 'grass', label: 'Трава: северная синева (bluetint)', url: 'textures/Grass/Grass_bluetint/Grass_bluetint_up.webp', matchKey: 'grass_bluetint' },
  { id: 'Grass_swamp_normal', group: 'grass', label: 'Болото: трава обычная', url: 'textures/Grass/Grass_swamp_normal/Grass_swamp_normal_up.webp', matchKey: 'grass_swamp_normal' },
  { id: 'Grass_swamp_lighted', group: 'grass', label: 'Болото: светлый мох', url: 'textures/Grass/Grass_swamp_lighted/Grass_swamp_lighted_up.webp', matchKey: 'grass_swamp_lighted' },
  { id: 'Grass_swamp_dark', group: 'grass', label: 'Болото: тёмная топь', url: 'textures/Grass/Grass_swamp_dark/Grass_swamp_dark_up.webp', matchKey: 'grass_swamp_dark' },
  { id: 'Grass_corrupted', group: 'grass', label: 'Скверна: трава (corrupted)', url: 'textures/Grass/Grass_corrupted/Grass_corrupted_up.webp', matchKey: 'grass_corrupted' },
  { id: 'Grass_overcorrupted', group: 'grass', label: 'Скверна: глубокая (overcorrupted)', url: 'textures/Grass/Grass_overcorrupted/Grass_overcorrupted_up.webp', matchKey: 'grass_overcorrupted' },
  // Dirt (11)
  { id: 'dirt_normal', group: 'dirt', label: 'Грунт: тёплая земля (normal)', url: 'textures/Dirt/dirt_normal/dirt_normal_up.webp', matchKey: 'dirt_normal' },
  { id: 'dirt_lighted', group: 'dirt', label: 'Грунт: светлый песок/тропа', url: 'textures/Dirt/dirt_lighted/dirt_lighted_up.webp', matchKey: 'dirt_lighted' },
  { id: 'dirt_lighted_rocks', group: 'dirt', label: 'Грунт: светлый с камнями', url: 'textures/Dirt/dirt_lighted_rocks/dirt_lighted_rocks_up.webp', matchKey: 'dirt_lighted_rocks' },
  { id: 'dirt_desatured', group: 'dirt', label: 'Грунт: пыльный тракт (desatured)', url: 'textures/Dirt/dirt_desatured/dirt_desatured_up.webp', matchKey: 'dirt_desatured' },
  { id: 'dirt_desatured_rocks', group: 'dirt', label: 'Грунт: каменистый тракт (rocks)', url: 'textures/Dirt/dirt_desatured_rocks/dirt_desatured_rocks_up.webp', matchKey: 'dirt_desatured_rocks' },
  { id: 'dirt_overdesatured', group: 'dirt', label: 'Грунт: серая утоптанная земля', url: 'textures/Dirt/dirt_overdesatured/dirt_overdesatured_up.webp', matchKey: 'dirt_overdesatured' },
  { id: 'dirt_clay', group: 'dirt', label: 'Грунт: глина (clay)', url: 'textures/Dirt/dirt_clay/dirt_clay_up.webp', matchKey: 'dirt_clay' },
  { id: 'dirt_claydarked', group: 'dirt', label: 'Грунт: тёмная глина/грязь', url: 'textures/Dirt/dirt_claydarked/dirt_claydarked_up.webp', matchKey: 'dirt_claydarked' },
  { id: 'dirt_corrupted', group: 'dirt', label: 'Грунт: скверна (corrupted)', url: 'textures/Dirt/dirt_corrupted/dirt_corrupted_up.webp', matchKey: 'dirt_corrupted' },
  { id: 'dirt_corrupted_lighted', group: 'dirt', label: 'Грунт: светлая скверна', url: 'textures/Dirt/dirt_corrupted_lighted/dirt_corrupted_lighted_up.webp', matchKey: 'dirt_corrupted_lighted' },
  { id: 'dirt_overcorrupted', group: 'dirt', label: 'Грунт: тёмная скверна', url: 'textures/Dirt/dirt_overcorrupted/dirt_overcorrupted_up.webp', matchKey: 'dirt_overcorrupted' },
  { id: 'floor_19', group: 'dirt', label: 'Грунт: светлая с камнями (floor 19)', url: 'textures/art/road_dirt_rocks_warm.webp', matchKey: 'floor 19' },
  { id: 'floor_13', group: 'dirt', label: 'Грунт: тёмная лесная с камнями (floor 13)', url: 'textures/art/road_dirt_rocks_dark.webp', matchKey: 'floor 13' },
  // Snow (3 — строго без step!)
  { id: 'snow_normal', group: 'snow', label: 'Снег: свежий белый (normal)', url: 'textures/Snow/snow_normal.webp', matchKey: 'snow_normal' },
  { id: 'snow_dark', group: 'snow', label: 'Снег: тенистый синий (dark)', url: 'textures/Snow/snow_dark.webp', matchKey: 'snow_dark' },
  { id: 'snow_super_dark', group: 'snow', label: 'Снег: глубокая тень / наст', url: 'textures/Snow/snow_super_dark.webp', matchKey: 'snow_super_dark' },
];

export interface LoadedTextureState {
  total: number;
  loaded: number;
  source: 'builtin' | 'local';
}


export const ART_ASSET_URLS: Record<string, string> = {
  floor_arena_sand: 'textures/art/floor_arena_sand.webp',
  floor_wood_slum: 'textures/art/floor_wood_slum.webp',
  floor_wood_pine: 'textures/art/floor_wood_pine.webp',
  floor_wood_oak: 'textures/art/floor_wood_oak.webp',
  floor_wood_walnut: 'textures/art/floor_wood_walnut.webp',
  floor_wood_parquet: 'textures/art/floor_wood_parquet.webp',
  sewer_walkway: 'textures/art/sewer_walkway.webp',
  sewer_water: 'textures/art/sewer_water.webp',
  prop_scaffold: 'textures/art/prop_scaffold.webp',
  prop_herald_podium: 'textures/art/prop_herald_podium.webp',
  prop_toilet: 'textures/art/prop_toilet.webp',
  prop_public_latrine: 'textures/art/prop_public_latrine.webp',
  floor_bath_mosaic: 'textures/art/floor_bath_mosaic.webp',
  prop_stage_curtain: 'textures/art/prop_stage_curtain.webp',
  wall_rampart_pavers: 'textures/art/wall_rampart_pavers.webp',
  prop_cannon: 'textures/art/prop_cannon.webp',
  moat_cliff_rocks: 'textures/art/moat_cliff_rocks.webp',
  courtyard_grass: 'textures/art/courtyard_grass.webp',
  prop_crane: 'textures/art/prop_crane.webp',
  prop_safe_vault: 'textures/art/prop_safe_vault.webp',
  prop_buttress: 'textures/art/prop_buttress.webp',
  rock_river_1: 'textures/art/rock_river_1.webp',
  rock_river_2: 'textures/art/rock_river_2.webp',
  rock_river_3: 'textures/art/rock_river_3.webp',
  prop_stairs_stone: 'textures/art/prop_stairs_stone.webp',
  prop_table_poor: 'textures/art/prop_table_poor.webp',
  prop_table_common: 'textures/art/prop_table_common.webp',
  prop_table_noble: 'textures/art/prop_table_noble.webp',
  prop_chest_iron: 'textures/art/prop_chest_iron.webp',
  prop_bench: 'textures/art/prop_bench.webp',
  prop_pew: 'textures/art/prop_pew.webp',
  wood_dock: 'textures/art/wood_dock.webp',
  farm_wheat: 'textures/art/farm_wheat.webp',
  farm_plowed: 'textures/art/farm_plowed.webp',
  farm_pasture: 'textures/art/farm_pasture.webp',
  ship_cog: 'textures/art/ship_cog.webp',
  ship_caravel: 'textures/art/ship_caravel.webp',
  ship_boat: 'textures/art/ship_boat.webp',
  prop_hedge_summer: 'textures/art/prop_hedge_summer.webp',
  prop_hedge_winter: 'textures/art/prop_hedge_winter.webp',
  prop_hedge_swamp: 'textures/art/prop_hedge_swamp.webp',
  bush_summer_2: 'textures/art/bush_summer_2.webp',
  bush_summer_3: 'textures/art/bush_summer_3.webp',
  prop_lamp_post: 'textures/art/prop_lamp_post.webp',
  prop_candelabra: 'textures/art/prop_candelabra.webp',
  prop_column: 'textures/art/prop_column.webp',
  prop_wagon_covered: 'textures/art/prop_wagon_covered.webp',
  wall_timber_beam: 'textures/art/wall_timber_beam.webp',
  prop_water_trough: 'textures/art/prop_water_trough.webp',
  prop_hay: 'textures/art/prop_hay.webp',
  prop_hitching_post: 'textures/art/prop_hitching_post.webp',
  prop_counter: 'textures/art/prop_counter.webp',
  prop_gold_pile: 'textures/art/prop_gold_pile.webp',
  prop_wine_rack: 'textures/art/prop_wine_rack.webp',
  prop_weapon_rack: 'textures/art/prop_weapon_rack.webp',
  prop_workbench: 'textures/art/prop_workbench.webp',
  prop_prep_table: 'textures/art/prop_prep_table.webp',
  prop_wardrobe: 'textures/art/prop_wardrobe.webp',
  prop_outhouse: 'textures/art/prop_outhouse.webp',
  prop_stall_red: 'textures/art/prop_stall_red.webp',
  prop_stall_blue: 'textures/art/prop_stall_blue.webp',
  prop_stall_green: 'textures/art/prop_stall_green.webp',
  prop_throne: 'textures/art/prop_throne.webp',
  prop_altar: 'textures/art/prop_altar.webp',
  prop_anvil: 'textures/art/prop_anvil.webp',
  prop_coal_pile: 'textures/art/prop_coal_pile.webp',
  prop_statue: 'textures/art/prop_statue.webp',
  prop_boulder: 'textures/art/prop_boulder.webp',
  prop_flowerbed: 'textures/art/prop_flowerbed.webp',
  prop_map_table: 'textures/art/prop_map_table.webp',
  prop_arcane_circle: 'textures/art/prop_arcane_circle.webp',
  prop_thermal_pool: 'textures/art/prop_thermal_pool.webp',
  prop_potted_plant: 'textures/art/prop_potted_plant.webp',
  prop_cauldron: 'textures/art/prop_cauldron.webp',
  floor_checker_painted: 'textures/art/floor_checker_painted.webp',
  floor_marble_painted: 'textures/art/floor_marble_painted.webp',
  floor_straw_painted: 'textures/art/floor_straw_painted.webp',
  floor_arcane_painted: 'textures/art/floor_arcane_painted.webp',
  floor_casino_painted: 'textures/art/floor_casino_painted.webp',
  wall_house_stone: 'textures/art/wall_house_stone.webp',
  wall_fortress_stone: 'textures/art/wall_fortress_stone.webp',
  tower_round_stone: 'textures/art/tower_round_stone.webp',
  tower_square_stone: 'textures/art/tower_square_stone.webp',
  tower_round_wood: 'textures/art/tower_round_wood.webp',
  tower_square_wood: 'textures/art/tower_square_wood.webp',
  prop_bed_red: 'textures/art/prop_bed_red.webp',
  prop_bed_blue: 'textures/art/prop_bed_blue.webp',
  prop_bed_green: 'textures/art/prop_bed_green.webp',
  prop_rug_red: 'textures/art/prop_rug_red.webp',
  prop_rug_blue: 'textures/art/prop_rug_blue.webp',
  prop_rug_green: 'textures/art/prop_rug_green.webp',
  prop_table_feast: 'textures/art/prop_table_feast.webp',
  prop_table_negotiation: 'textures/art/prop_table_negotiation.webp',
  prop_table_round: 'textures/art/prop_table_round.webp',
  prop_desk: 'textures/art/prop_desk.webp',
  prop_bookshelf: 'textures/art/prop_bookshelf.webp',
  prop_hearth: 'textures/art/prop_hearth.webp',
  prop_bathtub: 'textures/art/prop_bathtub.webp',
  prop_barrel: 'textures/art/prop_barrel.webp',
  prop_crate: 'textures/art/prop_crate.webp',
  prop_chest: 'textures/art/prop_chest.webp',
  prop_sofa: 'textures/art/prop_sofa.webp',
  prop_well: 'textures/art/prop_well.webp',
  prop_fountain: 'textures/art/prop_fountain.webp',
  prop_cart: 'textures/art/prop_cart.webp',
  prop_stairs_spiral: 'textures/art/prop_stairs_spiral.webp',
  prop_stairs_wood: 'textures/art/prop_stairs_wood.webp',
  road_rocks_blocky_lit: 'textures/art/road_rocks_blocky_lit.webp',
  road_rocks_blocky_winter: 'textures/art/road_rocks_blocky_winter.webp',
  road_dirt_rocks_warm: 'textures/art/road_dirt_rocks_warm.webp',
  road_dirt_rocks_dark: 'textures/art/road_dirt_rocks_dark.webp',
  paving_large_tiles: 'textures/art/paving_large_tiles.webp',
  paving_large_tiles_winter: 'textures/art/paving_large_tiles_winter.webp',
  paving_tactical: 'textures/art/paving_tactical.webp',
  paving_tactical_winter: 'textures/art/paving_tactical_winter.webp',
  cobble_summer: 'textures/art/cobble_summer.webp',
  cobble_winter: 'textures/art/cobble_winter.webp',
  cobble_swamp: 'textures/art/cobble_swamp.webp',
  cobble_corrupted: 'textures/art/cobble_corrupted.webp',
  floor_wood_light: 'textures/art/floor_wood_light.webp',
  floor_wood_dark: 'textures/art/floor_wood_dark.webp',
  floor_stone_tile: 'textures/art/floor_stone_tile.webp',
  floor_warm_tile: 'textures/art/floor_warm_tile.webp',
  prop_bed_slum: 'textures/art/prop_bed_slum.webp',
  prop_bed_canopy: 'textures/art/prop_bed_canopy.webp',
  prop_carpenter_bench: 'textures/art/prop_carpenter_bench.webp',
  prop_shop_counter: 'textures/art/prop_shop_counter.webp',
  prop_gaming_table: 'textures/art/prop_gaming_table.webp',
  prop_roulette: 'textures/art/prop_roulette.webp',
  prop_filing_cabinet: 'textures/art/prop_filing_cabinet.webp',
  prop_cast_iron_stove: 'textures/art/prop_cast_iron_stove.webp',
  prop_tiled_stove: 'textures/art/prop_tiled_stove.webp',
  prop_chandelier_wheel: 'textures/art/prop_chandelier_wheel.webp',
  prop_chandelier_crystal: 'textures/art/prop_chandelier_crystal.webp',
  prop_washstand: 'textures/art/prop_washstand.webp',
  prop_folding_screen: 'textures/art/prop_folding_screen.webp',
  prop_clock: 'textures/art/prop_clock.webp',
  prop_alembic: 'textures/art/prop_alembic.webp',
  prop_telescope: 'textures/art/prop_telescope.webp',
  prop_globe: 'textures/art/prop_globe.webp',
  prop_confessional: 'textures/art/prop_confessional.webp',
  prop_lectern: 'textures/art/prop_lectern.webp',
  prop_bed_hospital: 'textures/art/prop_bed_hospital.webp',
  prop_surgical_table: 'textures/art/prop_surgical_table.webp',
  prop_manhole: 'textures/art/prop_manhole.webp',
  shore_sand_pebbles: 'textures/art/shore_sand_pebbles.webp',
  shore_snow_frost: 'textures/art/shore_snow_frost.webp',
  roof_snow_red: 'textures/art/roof_snow_red.webp',
  roof_snow_blue: 'textures/art/roof_snow_blue.webp',
  roof_snow_brown: 'textures/art/roof_snow_brown.webp',
  roof_snow_slate: 'textures/art/roof_snow_slate.webp',
  roof_green: 'textures/art/roof_green.webp',
  prop_chimney: 'textures/art/prop_chimney.webp',
  prop_dormer_red: 'textures/art/prop_dormer_red.webp',
  prop_dormer_blue: 'textures/art/prop_dormer_blue.webp',
  prop_dormer_brown: 'textures/art/prop_dormer_brown.webp',
  roof_red: 'textures/art/roof_red.webp',
  roof_blue: 'textures/art/roof_blue.webp',
  roof_brown: 'textures/art/roof_brown.webp',
  roof_slate: 'textures/art/roof_slate.webp',
  water_river: 'textures/art/water_river.webp',
  water_swamp: 'textures/art/water_swamp.webp',
  water_winter: 'textures/art/water_winter.webp',
  water_corrupted: 'textures/art/water_corrupted.webp',
  wall_masonry: 'textures/art/wall_masonry.webp',
  tree_summer_1: 'textures/art/tree_summer_1.webp',
  tree_summer_2: 'textures/art/tree_summer_2.webp',
  tree_summer_3: 'textures/art/tree_summer_3.webp',
  tree_autumn_1: 'textures/art/tree_autumn_1.webp',
  tree_winter_1: 'textures/art/tree_winter_1.webp',
  tree_swamp_1: 'textures/art/tree_swamp_1.webp',
  tree_corrupted_1: 'textures/art/tree_corrupted_1.webp',
  bush_summer_1: 'textures/art/bush_summer_1.webp',
  bush_winter_1: 'textures/art/bush_winter_1.webp',
  bush_swamp_1: 'textures/art/bush_swamp_1.webp',
};

const loadedArtImages = new Map<string, HTMLImageElement>();

export function getLoadedArtImage(id: string): HTMLImageElement | null {
  return loadedArtImages.get(id) ?? null;
}

const loadedImages = new Map<string, HTMLImageElement>();
const customObjectUrls: string[] = [];
let preloadPromise: Promise<LoadedTextureState> | null = null;
let currentSource: 'builtin' | 'local' = 'builtin';

function resolveAssetUrl(rel: string): string {
  const base = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  const normBase = base.endsWith('/') ? base : `${base}/`;
  return `${normBase}${rel.replace(/^\/+/, '')}`;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function getLoadedTextureState(): LoadedTextureState {
  return {
    total: TEXTURE_CATALOG.length,
    loaded: loadedImages.size,
    source: currentSource,
  };
}

export function getLoadedTextureImage(id: string): HTMLImageElement | null {
  return loadedImages.get(id) ?? null;
}

/** Предзагружает текстуры: сначала проверяет public/textures/manifest.json (после sync-textures), затем встроенные WebP */
export function preloadBuiltinTextures(
  onReady?: (state: LoadedTextureState) => void
): Promise<LoadedTextureState> {
  if (preloadPromise) {
    preloadPromise.then((st) => onReady?.(st));
    return preloadPromise;
  }

  preloadPromise = (async () => {
    let customMap: Record<string, string> = {};
    try {
      const resp = await fetch(resolveAssetUrl('textures/manifest.json'), { cache: 'no-cache' });
      if (resp.ok) {
        const json = (await resp.json()) as { files?: Record<string, string> };
        if (json?.files && typeof json.files === 'object') {
          customMap = json.files;
          if (Object.keys(customMap).length > 0) {
            currentSource = 'local';
          }
        }
      }
    } catch {
      // Используем встроенные WebP
    }

    await Promise.all(
      TEXTURE_CATALOG.map(async (item) => {
        if (loadedImages.has(item.id)) return;
        const customUrl = customMap[item.id];
        let img: HTMLImageElement | null = null;
        if (customUrl) {
          img = await loadImage(resolveAssetUrl(customUrl));
        }
        if (!img) {
          img = await loadImage(resolveAssetUrl(item.url));
        }
        if (img) {
          loadedImages.set(item.id, img);
        }
      })
    );

    await Promise.all(
      Object.entries(ART_ASSET_URLS).map(async ([artId, artUrl]) => {
        if (loadedArtImages.has(artId)) return;
        const img = await loadImage(resolveAssetUrl(artUrl));
        if (img) {
          loadedArtImages.set(artId, img);
        }
      })
    );

    const st = getLoadedTextureState();
    onReady?.(st);
    return st;
  })();

  return preloadPromise;
}

/**
 * Позволяет напрямую указать локальную папку Textures с ПК (например C:\Users\bulba\Downloads\Textures).
 * Автоматически подхватывает Dirt, Grass и Snow (строго игнорирует .meta и snow*_step_*).
 */
export async function loadCustomTexturesFromFiles(
  files: FileList | File[]
): Promise<LoadedTextureState> {
  const list = Array.from(files);
  const byId = new Map<string, File>();

  for (const f of list) {
    const nameLower = f.name.toLowerCase();
    const pathLower = (
      (f as File & { webkitRelativePath?: string }).webkitRelativePath ?? f.name
    ).toLowerCase();

    if (!/\.(png|webp|jpe?g)$/.test(nameLower)) continue;
    if (nameLower.includes('_step_') || pathLower.includes('_step_') || nameLower.includes('_nrm')) continue;
    if (nameLower.endsWith('.meta')) continue;

    // Для папок с 4 направлениями приоритетно берём *_up.* (остальные — точные повороты)
    for (const item of TEXTURE_CATALOG) {
      const k = item.matchKey;
      const baseNoExt = nameLower.replace(/\.(png|webp|jpe?g)$/, '');
      const exactSnow = baseNoExt === k;
      const exactUp = baseNoExt === `${k}_up`;
      const exactAnyDir =
        baseNoExt === `${k}_down` ||
        baseNoExt === `${k}_left` ||
        baseNoExt === `${k}_right`;

      if (exactSnow || exactUp) {
        byId.set(item.id, f);
        break;
      } else if (exactAnyDir && !byId.has(item.id)) {
        byId.set(item.id, f);
        break;
      }
    }
  }

  if (byId.size === 0) {
    return getLoadedTextureState();
  }

  for (const u of customObjectUrls) {
    URL.revokeObjectURL(u);
  }
  customObjectUrls.length = 0;

  await Promise.all(
    Array.from(byId.entries()).map(async ([id, file]) => {
      const url = URL.createObjectURL(file);
      customObjectUrls.push(url);
      const img = await loadImage(url);
      if (img) {
        loadedImages.set(id, img);
      }
    })
  );

  currentSource = 'local';
  return getLoadedTextureState();
}

export interface RoofPatternSet {
  red: CanvasPattern | null;
  blue: CanvasPattern | null;
  brown: CanvasPattern | null;
  slate: CanvasPattern | null;
  green: CanvasPattern | null;
}

export interface TexturePack {
  biome: BiomePalette;
  grass: CanvasPattern | null;
  grassAlt: CanvasPattern | null;
  grassAltRotated: CanvasPattern | null;
  dirt: CanvasPattern | null;
  dirtRocks: CanvasPattern | null;
  courtyard: CanvasPattern | null;
  courtyardGrass: CanvasPattern | null;
  cobble: CanvasPattern | null;
  bridgeStone: CanvasPattern | null;
  dockWood: CanvasPattern | null;
  farms: {
    wheat: CanvasPattern | null;
    plowed: CanvasPattern | null;
    pasture: CanvasPattern | null;
  };
  shipSprites: {
    cog: HTMLImageElement | null;
    caravel: HTMLImageElement | null;
    boat: HTMLImageElement | null;
  };
  hedgeSprite: HTMLImageElement | null;
  rockSprites: HTMLImageElement[];
  water: CanvasPattern | null;
  roofs: RoofPatternSet;
  roofsSnow: RoofPatternSet;
  shoreSand: CanvasPattern | null;
  snowCap: CanvasPattern | null;
  floors: Record<FloorMaterial, CanvasPattern | null>;
  stoneWall: CanvasPattern | null;
  houseStoneWall: CanvasPattern | null;
  timberWall: CanvasPattern | null;
  fortressWall: CanvasPattern | null;
  rampartPavers: CanvasPattern | null;
  moatCliff: CanvasPattern | null;
  sewerWalkway: CanvasPattern | null;
  sewerWater: CanvasPattern | null;
  specialFloors: {
    checker: CanvasPattern | null;
    marble: CanvasPattern | null;
    straw: CanvasPattern | null;
    arcane: CanvasPattern | null;
    casino: CanvasPattern | null;
    arenaSand: CanvasPattern | null;
    bathMosaic: CanvasPattern | null;
  };
  towerSprites: {
    roundStone: HTMLImageElement | null;
    squareStone: HTMLImageElement | null;
    roundWood: HTMLImageElement | null;
    squareWood: HTMLImageElement | null;
  };
  propSprites: Record<string, HTMLImageElement | null>;
  treeSprites: HTMLImageElement[];
  bushSprites: HTMLImageElement[];
  hasRealTextures: boolean;
}

function makeOffscreen(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function makeImagePattern(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  worldTileSize: number,
  angleDeg = 0,
  offsetX = 0,
  offsetY = 0
): CanvasPattern | null {
  if (!img || img.naturalWidth === 0) return null;
  const pat = ctx.createPattern(img, 'repeat');
  if (!pat) return null;
  const sx = worldTileSize / img.naturalWidth;
  const sy = worldTileSize / img.naturalHeight;
  const mat = new DOMMatrix()
    .translate(offsetX, offsetY)
    .rotate(angleDeg)
    .scale(sx, sy);
  pat.setTransform(mat);
  return pat;
}

/** Фоллбек живописной травы/земли до подгрузки WebP */
function createFallbackGroundCanvas(rng: RNG, hex: string, size = 256): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  const noise = createNoise2D(() => rng.next());
  ctx.fillStyle = hex;
  ctx.fillRect(0, 0, size, size);
  const baseData = ctx.getImageData(0, 0, size, size);
  const d = baseData.data;
  const br = d[0];
  const bg = d[1];
  const bb = d[2];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const ax = (x / size) * Math.PI * 2;
      const ay = (y / size) * Math.PI * 2;
      const n1 = noise(Math.cos(ax) * 1.6 + Math.sin(ay) * 0.7, Math.sin(ax) * 1.6 + Math.cos(ay) * 0.7);
      const n2 = noise(Math.cos(ax * 2) * 3.4, Math.sin(ay * 2) * 3.4);
      const delta = (n1 * 0.7 + n2 * 0.3) * 14;
      const idx = (y * size + x) * 4;
      d[idx] = Math.max(0, Math.min(255, Math.round(br + delta)));
      d[idx + 1] = Math.max(0, Math.min(255, Math.round(bg + delta * 1.05)));
      d[idx + 2] = Math.max(0, Math.min(255, Math.round(bb + delta * 0.85)));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(baseData, 0, 0);
  return c;
}

/** Текстура деревянных досок (светлых или тёмных) */
function createWoodCanvas(
  rng: RNG,
  baseR: number,
  baseG: number,
  baseB: number,
  size = 160
): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  const planks = 8;
  const plankH = size / planks;

  for (let row = 0; row < planks; row++) {
    const y = row * plankH;
    const tone = rng.range(-12, 12);
    ctx.fillStyle = `rgb(${Math.round(baseR + tone)}, ${Math.round(baseG + tone * 0.85)}, ${Math.round(baseB + tone * 0.65)})`;
    ctx.fillRect(0, y, size, plankH);

    ctx.strokeStyle = 'rgba(55, 34, 16, 0.11)';
    ctx.lineWidth = 1;
    for (let g = 0; g < 3; g++) {
      const gy = y + rng.range(2, plankH - 2);
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.bezierCurveTo(
        size * 0.33,
        gy + rng.range(-1.4, 1.4),
        size * 0.66,
        gy + rng.range(-1.4, 1.4),
        size,
        gy
      );
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(42, 26, 12, 0.36)';
    ctx.fillRect(0, y, size, 1.1);

    const jointX = ((row * 53 + rng.int(12, 36)) % (size - 16)) + 8;
    ctx.fillRect(jointX, y, 1.1, plankH);
  }
  return c;
}

/** Текстура каменной или тёплой терракотовой плитки */
function createTileCanvas(
  rng: RNG,
  baseR: number,
  baseG: number,
  baseB: number,
  gridCount = 4,
  size = 160
): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  ctx.fillStyle = 'rgb(62, 56, 50)';
  ctx.fillRect(0, 0, size, size);

  const cell = size / gridCount;
  const gap = 2.0;

  for (let gy = 0; gy < gridCount; gy++) {
    for (let gx = 0; gx < gridCount; gx++) {
      const tone = rng.range(-10, 10);
      const x = gx * cell + gap * 0.5;
      const y = gy * cell + gap * 0.5;
      const w = cell - gap;
      const h = cell - gap;

      ctx.fillStyle = `rgb(${Math.round(baseR + tone)}, ${Math.round(baseG + tone * 0.92)}, ${Math.round(baseB + tone * 0.86)})`;
      ctx.fillRect(x, y, w, h);

      ctx.fillStyle = 'rgba(255, 245, 225, 0.14)';
      ctx.fillRect(x, y, w, 1.6);
      ctx.fillRect(x, y, 1.6, h);
      ctx.fillStyle = 'rgba(20, 16, 12, 0.16)';
      ctx.fillRect(x, y + h - 1.6, w, 1.6);
      ctx.fillRect(x + w - 1.6, y, 1.6, h);
    }
  }
  return c;
}

/** Текстура каменной кладки для городских стен и башен */
function createStoneWallCanvas(rng: RNG, biome: BiomePalette, size = 160): HTMLCanvasElement {
  const [c, ctx] = makeOffscreen(size);
  ctx.fillStyle = biome.isWinter ? '#565d68' : biome.isCorrupted ? '#3f394c' : '#58544e';
  ctx.fillRect(0, 0, size, size);

  const rows = 8;
  const rh = size / rows;
  const baseR = biome.isWinter ? 148 : biome.isCorrupted ? 116 : 138;
  const baseG = biome.isWinter ? 152 : biome.isCorrupted ? 110 : 134;
  const baseB = biome.isWinter ? 160 : biome.isCorrupted ? 132 : 126;

  for (let r = 0; r < rows; r++) {
    let x = (r % 2) * -14;
    while (x < size) {
      const bw = rng.range(18, 32);
      const tone = rng.range(-13, 14);
      ctx.fillStyle = `rgb(${Math.round(baseR + tone)}, ${Math.round(baseG + tone)}, ${Math.round(baseB + tone)})`;
      ctx.beginPath();
      ctx.roundRect(x + 1.1, r * rh + 1.1, bw - 2.2, rh - 2.2, 2.2);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 250, 240, 0.14)';
      ctx.fillRect(x + 2, r * rh + 1.6, bw - 4, 1.8);
      x += bw;
    }
  }
  return c;
}

/**
 * Создаёт полноценный набор текстур с учётом выбранного биома, пользовательских текстур
 * (Grass / Dirt / Snow) и масштаба тайлинга.
 */
export function createTexturePack(
  ctx: CanvasRenderingContext2D,
  config: Pick<CityConfig, 'seed' | 'biome' | 'groundTexture' | 'dirtTexture' | 'textureScale' | 'roadStyle' | 'dayOfYear' | 'seasonMode' | 'weatherMode'>
): TexturePack {
  const rng = new RNG(config.seed ^ 0x51a9c3);
  const biome = getBiomePalette(resolveEffectiveBiome(config));
  const tScale = Math.max(0.45, Math.min(2.6, config.textureScale ?? 1.0));

  const groundId =
    !config.groundTexture || config.groundTexture === 'auto'
      ? biome.defaultGround
      : config.groundTexture;
  const groundAltId =
    !config.groundTexture || config.groundTexture === 'auto'
      ? biome.defaultGroundAlt
      : groundId;
  const dirtId =
    !config.dirtTexture || config.dirtTexture === 'auto'
      ? biome.defaultDirt
      : config.dirtTexture;
  const dirtRockId =
    !config.dirtTexture || config.dirtTexture === 'auto'
      ? biome.defaultDirtRock
      : dirtId;

  const groundImg = getLoadedTextureImage(groundId);
  const groundAltImg = getLoadedTextureImage(groundAltId) ?? groundImg;
  const dirtImg = getLoadedTextureImage(dirtId);
  const dirtRockImg = getLoadedTextureImage(dirtRockId) ?? dirtImg;

  const makeScaledPattern = (
    canvas: HTMLCanvasElement,
    worldTileSize: number
  ): CanvasPattern | null => {
    const pat = ctx.createPattern(canvas, 'repeat');
    if (!pat) return null;
    const s = worldTileSize / canvas.width;
    pat.setTransform(new DOMMatrix().scale(s, s));
    return pat;
  };

  // Размер тайла в клетках карты (28 клеток = живописные плавные переливы без "песка" и сетки)
  const groundWorldTile = 28 * tScale;
  const dirtWorldTile = 22 * tScale;

  const grassPat =
    makeImagePattern(ctx, groundImg, groundWorldTile, 0, (config.seed % 19) * 1.1, (config.seed % 13) * 1.3) ??
    makeScaledPattern(createFallbackGroundCanvas(rng.fork(1), biome.fallbackGroundHex), 16 * tScale);

  const grassAltPat =
    makeImagePattern(
      ctx,
      groundAltImg,
      groundWorldTile * 1.37,
      90,
      ((config.seed >> 3) % 23) * 1.7,
      ((config.seed >> 5) % 17) * 1.9
    ) ?? grassPat;

  const grassAltRotPat =
    makeImagePattern(
      ctx,
      groundImg,
      groundWorldTile * 1.68,
      180,
      ((config.seed >> 7) % 29) * 1.3,
      ((config.seed >> 9) % 19) * 1.5
    ) ?? grassPat;

  const dirtPat =
    makeImagePattern(ctx, dirtImg, dirtWorldTile, 0, (config.seed % 11) * 0.9, (config.seed % 7) * 1.1) ??
    makeScaledPattern(createFallbackGroundCanvas(rng.fork(2), biome.fallbackDirtHex), 12 * tScale);

  const dirtRocksPat =
    makeImagePattern(ctx, dirtRockImg, dirtWorldTile * 0.92, 90, 4.3, 7.1) ?? dirtPat;

  const floorDirtPat =
    makeImagePattern(ctx, getLoadedTextureImage('dirt_overdesatured') ?? dirtImg, 10 * tScale, 0, 1.5, 2.5) ??
    makeScaledPattern(createFallbackGroundCanvas(rng.fork(7), '#8b775c', 128), 6.0);

  // Подбираем растровые текстуры дорог по выбранному стилю плитки (`roadStyle`, v63)!
  const roadStyle = config.roadStyle ?? 'tactical_pavers';
  const waterId = biome.isWinter
    ? 'water_winter'
    : biome.isSwamp
      ? 'water_swamp'
      : biome.isCorrupted
        ? 'water_corrupted'
        : 'water_river';

  let cobblePat: CanvasPattern | null = null;
  if (roadStyle === 'blocky_rocks') {
    const brId = biome.isWinter ? 'road_rocks_blocky_winter' : 'road_rocks_blocky_lit';
    // Живописная каменная кладка пользователя (`road_rocks_blocky` + 3D-освещение по карте нормалей NRM!)
    cobblePat = makeImagePattern(ctx, getLoadedArtImage(brId), 5.8 * tScale, 0, 0.3, 0.4);
  } else if (roadStyle === 'dirt_rocks_warm') {
    // Тёплая грунтовая дорога с галькой и камнями (`floor 19` — для малых городов!)
    cobblePat = makeImagePattern(ctx, getLoadedArtImage('road_dirt_rocks_warm'), 12.2 * tScale, 0, 0.5, 0.7);
  } else if (roadStyle === 'dirt_rocks_dark') {
    // Тёмная лесная/грязевая дорога с камнями и мхом (`floor 13` — для малых городов!)
    cobblePat = makeImagePattern(ctx, getLoadedArtImage('road_dirt_rocks_dark'), 12.2 * tScale, 0, 0.4, 0.6);
  } else if (roadStyle === 'dirt_roads') {
    cobblePat = dirtRocksPat ?? dirtPat;
  } else if (roadStyle === 'large_tiles') {
    const ltId = biome.isWinter ? 'paving_large_tiles_winter' : 'paving_large_tiles';
    // Крупные гладкие квадратные плиты без травы
    cobblePat = makeImagePattern(ctx, getLoadedArtImage(ltId), 5.6 * tScale, 0, 0.2, 0.3);
  } else if (roadStyle === 'tactical_pavers') {
    const tpId = biome.isWinter ? 'paving_tactical_winter' : 'paving_tactical';
    // Светлая мелкозернистая мостовая в стиле TacticalMap
    cobblePat = makeImagePattern(ctx, getLoadedArtImage(tpId), 8.2 * tScale, 0, 0.3, 0.5);
  } else {
    const cobbleId = biome.isWinter
      ? 'cobble_winter'
      : biome.isSwamp
        ? 'cobble_swamp'
        : biome.isCorrupted
          ? 'cobble_corrupted'
          : 'cobble_summer';
    cobblePat = makeImagePattern(ctx, getLoadedArtImage(cobbleId), 7.2 * tScale, 0, 0.4, 0.7);
  }
  const waterPat = makeImagePattern(ctx, getLoadedArtImage(waterId), 15.0, 0, 1.1, 2.3);
  const masonryPat =
    makeImagePattern(ctx, getLoadedArtImage('wall_masonry'), 5.2, 0, 0.2, 0.5) ??
    makeScaledPattern(createStoneWallCanvas(rng.fork(8), biome), 3.6);

  const roofPatterns: RoofPatternSet = {
    red: makeImagePattern(ctx, getLoadedArtImage('roof_red'), 6.2),
    blue: makeImagePattern(ctx, getLoadedArtImage('roof_blue'), 6.2),
    brown: makeImagePattern(ctx, getLoadedArtImage('roof_brown'), 6.2),
    slate: makeImagePattern(ctx, getLoadedArtImage('roof_slate'), 6.2),
    green: makeImagePattern(ctx, getLoadedArtImage('roof_green'), 6.2),
  };
  const roofSnowPatterns: RoofPatternSet = {
    red: makeImagePattern(ctx, getLoadedArtImage('roof_snow_red'), 6.2),
    blue: makeImagePattern(ctx, getLoadedArtImage('roof_snow_blue'), 6.2),
    brown: makeImagePattern(ctx, getLoadedArtImage('roof_snow_brown'), 6.2),
    slate: makeImagePattern(ctx, getLoadedArtImage('roof_snow_slate'), 6.2),
    green: makeImagePattern(ctx, getLoadedArtImage('roof_snow_slate'), 6.2),
  };
  const shoreSandPat = makeImagePattern(
    ctx,
    getLoadedArtImage(biome.isWinter ? 'shore_snow_frost' : 'shore_sand_pebbles'),
    8.6 * tScale,
    0,
    0.3,
    0.4
  );
  const snowCapPat =
    makeImagePattern(ctx, getLoadedTextureImage('snow_normal'), 16.0 * tScale, 0, 0.5, 0.8) ??
    makeImagePattern(ctx, getLoadedTextureImage('snow_dark'), 16.0 * tScale, 0, 0.5, 0.8);

  const floorWoodSlum =
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_slum'), 4.6) ??
    makeScaledPattern(createWoodCanvas(rng.fork(31), 124, 102, 78), 3.6);
  const floorWoodPine =
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_pine'), 4.5) ??
    makeScaledPattern(createWoodCanvas(rng.fork(32), 192, 158, 112), 3.4);
  const floorWoodLight =
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_oak'), 4.4) ??
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_light'), 4.4) ??
    makeScaledPattern(createWoodCanvas(rng.fork(3), 204, 174, 128), 3.4);
  const floorWoodDark =
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_walnut'), 4.4) ??
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_dark'), 4.4) ??
    makeScaledPattern(createWoodCanvas(rng.fork(4), 156, 122, 84), 3.4);
  const floorWoodParquet =
    makeImagePattern(ctx, getLoadedArtImage('floor_wood_parquet'), 4.8) ??
    floorWoodLight;
  const floorStoneTile =
    makeImagePattern(ctx, getLoadedArtImage('floor_stone_tile'), 4.8) ??
    makeScaledPattern(createTileCanvas(rng.fork(5), 146, 142, 134, 4), 3.8);
  const floorWarmTile =
    makeImagePattern(ctx, getLoadedArtImage('floor_warm_tile'), 4.6) ??
    makeScaledPattern(createTileCanvas(rng.fork(6), 178, 124, 92, 4), 3.6);

  // Живописные кроны деревьев и кустов под выбранный биом
  const pickSprites = (ids: string[]): HTMLImageElement[] =>
    ids.map((id) => getLoadedArtImage(id)).filter((im): im is HTMLImageElement => Boolean(im));

  const treeIds = biome.isWinter
    ? ['tree_winter_1']
    : biome.isSwamp
      ? ['tree_swamp_1', 'tree_summer_2']
      : biome.isCorrupted
        ? ['tree_corrupted_1']
        : biome.id === 'steppe'
          ? ['tree_autumn_1', 'tree_summer_3']
          : biome.id === 'northern'
            ? ['tree_summer_2', 'tree_summer_1']
            : ['tree_summer_1', 'tree_summer_2', 'tree_summer_3'];

  const bushIds = biome.isWinter
    ? ['bush_winter_1']
    : biome.isSwamp
      ? ['bush_swamp_1']
      : ['bush_summer_1', 'bush_summer_2', 'bush_summer_3'];

  return {
    biome,
    grass: grassPat,
    grassAlt: grassAltPat,
    grassAltRotated: grassAltRotPat,
    dirt: dirtPat,
    dirtRocks: dirtRocksPat,
    courtyard: dirtPat,
    courtyardGrass:
      biome.isWinter
        ? grassPat
        : makeImagePattern(ctx, getLoadedArtImage('courtyard_grass'), 10.5 * tScale, 0, 0.3, 0.5) ?? grassAltPat,
    cobble: cobblePat,
    bridgeStone:
      makeImagePattern(
        ctx,
        getLoadedArtImage(biome.isWinter ? 'paving_tactical_winter' : 'paving_tactical'),
        6.2,
        0,
        0.2,
        0.3
      ) ??
      makeImagePattern(ctx, getLoadedArtImage('floor_stone_tile'), 4.8) ??
      floorStoneTile,
    dockWood:
      makeImagePattern(ctx, getLoadedArtImage('wood_dock'), 5.2, 0, 0.1, 0.2) ?? floorWoodDark,
    farms: {
      wheat: makeImagePattern(ctx, getLoadedArtImage('farm_wheat'), 10.5),
      plowed: makeImagePattern(ctx, getLoadedArtImage('farm_plowed'), 9.5),
      pasture: makeImagePattern(ctx, getLoadedArtImage('farm_pasture'), 11.5),
    },
    shipSprites: {
      cog: getLoadedArtImage('ship_cog'),
      caravel: getLoadedArtImage('ship_caravel'),
      boat: getLoadedArtImage('ship_boat'),
    },
    hedgeSprite: getLoadedArtImage(
      biome.isWinter ? 'prop_hedge_winter' : biome.isSwamp ? 'prop_hedge_swamp' : 'prop_hedge_summer'
    ),
    rockSprites: pickSprites(['rock_river_1', 'rock_river_2', 'rock_river_3']),
    water: waterPat,
    roofs: roofPatterns,
    roofsSnow: roofSnowPatterns,
    shoreSand: shoreSandPat,
    snowCap: snowCapPat,
    floors: {
      wood_slum: floorWoodSlum,
      wood_pine: floorWoodPine,
      wood_light: floorWoodLight,
      wood_dark: floorWoodDark,
      wood_parquet: floorWoodParquet,
      stone_tile: floorStoneTile,
      warm_tile: floorWarmTile,
      dirt: floorDirtPat,
    },
    stoneWall: masonryPat,
    houseStoneWall:
      makeImagePattern(ctx, getLoadedArtImage('wall_house_stone'), 2.8, 0, 0.1, 0.2) ?? masonryPat,
    timberWall:
      makeImagePattern(ctx, getLoadedArtImage('wall_timber_beam'), 2.6, 0, 0.1, 0.1) ?? null,
    fortressWall:
      makeImagePattern(ctx, getLoadedArtImage('wall_fortress_stone'), 4.4, 0, 0.2, 0.3) ?? masonryPat,
    rampartPavers:
      makeImagePattern(ctx, getLoadedArtImage('wall_rampart_pavers'), 5.2, 0, 0.1, 0.2) ?? masonryPat,
    moatCliff:
      makeImagePattern(ctx, getLoadedArtImage('moat_cliff_rocks'), 6.2, 0, 0.3, 0.4) ?? masonryPat,
    sewerWalkway:
      makeImagePattern(ctx, getLoadedArtImage('sewer_walkway'), 6.8, 0, 0.1, 0.2) ?? floorStoneTile,
    sewerWater:
      makeImagePattern(ctx, getLoadedArtImage('sewer_water'), 10.5, 0, 0.3, 0.5) ?? waterPat,
    specialFloors: {
      checker: makeImagePattern(ctx, getLoadedArtImage('floor_checker_painted'), 5.8),
      marble: makeImagePattern(ctx, getLoadedArtImage('floor_marble_painted'), 6.2),
      straw: makeImagePattern(ctx, getLoadedArtImage('floor_straw_painted'), 5.6),
      arcane: makeImagePattern(ctx, getLoadedArtImage('floor_arcane_painted'), 6.0),
      casino: makeImagePattern(ctx, getLoadedArtImage('floor_casino_painted'), 5.4),
      arenaSand: makeImagePattern(ctx, getLoadedArtImage('floor_arena_sand'), 7.0),
      bathMosaic: makeImagePattern(ctx, getLoadedArtImage('floor_bath_mosaic'), 5.8),
    },
    towerSprites: {
      roundStone: getLoadedArtImage('tower_round_stone'),
      squareStone: getLoadedArtImage('tower_square_stone'),
      roundWood: getLoadedArtImage('tower_round_wood'),
      squareWood: getLoadedArtImage('tower_square_wood'),
    },
    propSprites: {
      bed_red: getLoadedArtImage('prop_bed_red'),
      bed_blue: getLoadedArtImage('prop_bed_blue'),
      bed_green: getLoadedArtImage('prop_bed_green'),
      rug_red: getLoadedArtImage('prop_rug_red'),
      rug_blue: getLoadedArtImage('prop_rug_blue'),
      rug_green: getLoadedArtImage('prop_rug_green'),
      table_feast: getLoadedArtImage('prop_table_feast'),
      table_negotiation: getLoadedArtImage('prop_table_negotiation'),
      table_round: getLoadedArtImage('prop_table_round'),
      desk: getLoadedArtImage('prop_desk'),
      bookshelf: getLoadedArtImage('prop_bookshelf'),
      hearth: getLoadedArtImage('prop_hearth'),
      bathtub: getLoadedArtImage('prop_bathtub'),
      barrel: getLoadedArtImage('prop_barrel'),
      crate: getLoadedArtImage('prop_crate'),
      chest: getLoadedArtImage('prop_chest'),
      sofa: getLoadedArtImage('prop_sofa'),
      well: getLoadedArtImage('prop_well'),
      fountain: getLoadedArtImage('prop_fountain'),
      cart: getLoadedArtImage('prop_cart'),
      stairs_spiral: getLoadedArtImage('prop_stairs_spiral'),
      stairs_wood: getLoadedArtImage('prop_stairs_wood'),
      water_trough: getLoadedArtImage('prop_water_trough'),
      hay: getLoadedArtImage('prop_hay'),
      hitching_post: getLoadedArtImage('prop_hitching_post'),
      counter: getLoadedArtImage('prop_counter'),
      gold_pile: getLoadedArtImage('prop_gold_pile'),
      wine_rack: getLoadedArtImage('prop_wine_rack'),
      weapon_rack: getLoadedArtImage('prop_weapon_rack'),
      workbench: getLoadedArtImage('prop_workbench'),
      prep_table: getLoadedArtImage('prop_prep_table'),
      wardrobe: getLoadedArtImage('prop_wardrobe'),
      outhouse: getLoadedArtImage('prop_outhouse'),
      stall_red: getLoadedArtImage('prop_stall_red'),
      stall_blue: getLoadedArtImage('prop_stall_blue'),
      stall_green: getLoadedArtImage('prop_stall_green'),
      throne: getLoadedArtImage('prop_throne'),
      altar: getLoadedArtImage('prop_altar'),
      anvil: getLoadedArtImage('prop_anvil'),
      coal_pile: getLoadedArtImage('prop_coal_pile'),
      statue: getLoadedArtImage('prop_statue'),
      boulder: getLoadedArtImage('prop_boulder'),
      flowerbed: getLoadedArtImage('prop_flowerbed'),
      map_table: getLoadedArtImage('prop_map_table'),
      arcane_circle: getLoadedArtImage('prop_arcane_circle'),
      thermal_pool: getLoadedArtImage('prop_thermal_pool'),
      potted_plant: getLoadedArtImage('prop_potted_plant'),
      cauldron: getLoadedArtImage('prop_cauldron'),
      lamp_post: getLoadedArtImage('prop_lamp_post'),
      candelabra: getLoadedArtImage('prop_candelabra'),
      column: getLoadedArtImage('prop_column'),
      wagon_covered: getLoadedArtImage('prop_wagon_covered'),
      stairs_stone: getLoadedArtImage('prop_stairs_stone'),
      table_poor: getLoadedArtImage('prop_table_poor'),
      table_common: getLoadedArtImage('prop_table_common'),
      table_noble: getLoadedArtImage('prop_table_noble'),
      chest_iron: getLoadedArtImage('prop_chest_iron'),
      bench: getLoadedArtImage('prop_bench'),
      pew: getLoadedArtImage('prop_pew'),
      crane: getLoadedArtImage('prop_crane'),
      safe_vault: getLoadedArtImage('prop_safe_vault'),
      buttress: getLoadedArtImage('prop_buttress'),
      cannon: getLoadedArtImage('prop_cannon'),
      stage_curtain: getLoadedArtImage('prop_stage_curtain'),
      chimney: getLoadedArtImage('prop_chimney'),
      dormer_red: getLoadedArtImage('prop_dormer_red'),
      dormer_blue: getLoadedArtImage('prop_dormer_blue'),
      dormer_brown: getLoadedArtImage('prop_dormer_brown'),
      bed_hospital: getLoadedArtImage('prop_bed_hospital'),
      surgical_table: getLoadedArtImage('prop_surgical_table'),
      manhole: getLoadedArtImage('prop_manhole'),
      bed_slum: getLoadedArtImage('prop_bed_slum'),
      bed_canopy: getLoadedArtImage('prop_bed_canopy'),
      carpenter_bench: getLoadedArtImage('prop_carpenter_bench'),
      shop_counter: getLoadedArtImage('prop_shop_counter'),
      gaming_table: getLoadedArtImage('prop_gaming_table'),
      roulette: getLoadedArtImage('prop_roulette'),
      filing_cabinet: getLoadedArtImage('prop_filing_cabinet'),
      cast_iron_stove: getLoadedArtImage('prop_cast_iron_stove'),
      tiled_stove: getLoadedArtImage('prop_tiled_stove'),
      chandelier_wheel: getLoadedArtImage('prop_chandelier_wheel'),
      chandelier_crystal: getLoadedArtImage('prop_chandelier_crystal'),
      washstand: getLoadedArtImage('prop_washstand'),
      folding_screen: getLoadedArtImage('prop_folding_screen'),
      clock: getLoadedArtImage('prop_clock'),
      alembic: getLoadedArtImage('prop_alembic'),
      telescope: getLoadedArtImage('prop_telescope'),
      globe: getLoadedArtImage('prop_globe'),
      confessional: getLoadedArtImage('prop_confessional'),
      lectern: getLoadedArtImage('prop_lectern'),
      scaffold: getLoadedArtImage('prop_scaffold'),
      herald_podium: getLoadedArtImage('prop_herald_podium'),
      toilet: getLoadedArtImage('prop_toilet'),
      public_latrine: getLoadedArtImage('prop_public_latrine'),
    },
    treeSprites: pickSprites(treeIds),
    bushSprites: pickSprites(bushIds),
    hasRealTextures: Boolean(groundImg || dirtImg || cobblePat),
  };
}
