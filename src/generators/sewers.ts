import { RNG } from '../core/rng';
import { circlePoly, ensurePositiveWinding, pointInPoly, polyCentroid, rectPoly } from '../core/poly';
import { add, angleOf, clamp, dist, lerp, norm, perp, scale, sub } from '../core/vec';
import type {
  Building,
  CityConfig,
  CitySewerNetwork,
  District,
  Plaza,
  Polygon,
  PropItem,
  RiverData,
  Road,
  SeaData,
  SecretLocation,
  SewerBridge,
  SewerChamber,
  SewerNode,
  SewerPipeSpout,
  SewerTunnel,
  Vec2,
} from '../types';

interface SecretTemplate {
  title: string;
  category: SecretLocation['category'];
  chamberKind: SewerChamber['kind'];
  npc: string;
  inside: string;
  priceOrHook: string;
  preferDistricts: District['type'][];
}

const SECRET_TEMPLATES: SecretTemplate[] = [
  {
    title: 'Подземный Чёрный рынок «Медный клюв»',
    category: 'black_market',
    chamberKind: 'black_market',
    npc: 'Финниган, одноглазый торговец и 4 лавочника',
    inside: 'Просторный сводчатый зал с торговыми рядами: яды, редкие зелья, оружие без клейма, фальшивые документы',
    priceOrHook: 'Вход по паролю («Ворон клюёт на рассвете»). Редкие яды и реликвии от 15 зм',
    preferDistricts: ['market', 'craft', 'slums', 'harbor'],
  },
  {
    title: 'Тайный причал контрабандистов',
    category: 'smuggler',
    chamberKind: 'smuggler_cove',
    npc: 'Старый Ганс «Ржавый якорь»',
    inside: 'Подземная гавань с лодкой, деревянным причалом, краном, тюками заморского шёлка и выходом в реку',
    priceOrHook: 'Провоз мимо таможни: 10% от груза или 20 зм с персоны',
    preferDistricts: ['harbor', 'slums'],
  },
  {
    title: 'Святилище Пепельного Круга',
    category: 'cult',
    chamberKind: 'cult_sanctum',
    npc: 'Проповедник Малахия (бывший архивариус)',
    inside: 'Восьмиугольная подземная капелла со светящимся фиолетовым кругом, алтарём и запретными фолиантами',
    priceOrHook: 'Тайный знак мелом на стене. Опасность: охраняется фанатиками',
    preferDistricts: ['slums', 'noble', 'residential'],
  },
  {
    title: 'Убежище Теневого Синдиката',
    category: 'underground',
    chamberKind: 'thieves_den',
    npc: '«Сорока», координатор квартала',
    inside: 'Штаб с тактической картой патрулей, сейфами, сундуками с добычей, койками и ходами в коллекторы',
    priceOrHook: 'График ночных патрулей: 15 зм. Скупка краденого за 60% цены',
    preferDistricts: ['slums', 'harbor', 'market'],
  },
  {
    title: 'Подпольный аукцион «Безликие»',
    category: 'black_market',
    chamberKind: 'black_market',
    npc: 'Мадам Верена (всегда в фарфоровой маске)',
    inside: 'Закрытый подземный зал торгов: запрещённые артефакты, витрины с диковинками, охрана в масках',
    priceOrHook: 'Вход строго по серебряной марке (50 зм депозит)',
    preferDistricts: ['noble', 'market', 'military'],
  },
  {
    title: 'Нелегальный хирург «Чёрный ланцет»',
    category: 'hidden',
    chamberKind: 'hidden_lab',
    npc: 'Доктор Корвус (лишён лицензии Коллегии)',
    inside: 'Чистая подвальная операционная с цинковым столом, ширмами, койками и аптечным шкафом',
    priceOrHook: 'Лечение тяжёлых ран без доноса страже: 12 зм',
    preferDistricts: ['slums', 'craft', 'residential', 'harbor'],
  },
  {
    title: 'Подземная лаборатория дикого мага',
    category: 'underground',
    chamberKind: 'hidden_lab',
    npc: 'Арканист-отступник Тадеуш',
    inside: 'Сланцевые верстаки, медный алембик, нестабильные кристаллы, рунические обереги без лицензии',
    priceOrHook: 'Разыскивается Инквизицией! Дешёвые обереги: 4–8 зм (риск побочки)',
    preferDistricts: ['slums', 'craft', 'noble'],
  },
  {
    title: 'Подпольный игорный клуб «Красная кость»',
    category: 'hidden',
    chamberKind: 'hidden_lab',
    npc: 'Барон де ла Круа, распорядитель игр',
    inside: 'Тайный сводчатый зал с рулеткой, карточными столами, баром, диванами и высокой ставкой',
    priceOrHook: 'Рекомендация или ставка от 25 зм. Тайный выход в коллектор',
    preferDistricts: ['noble', 'military', 'residential'],
  },
  {
    title: 'Скупщик краденого «Тихие весы»',
    category: 'black_market',
    chamberKind: 'thieves_den',
    npc: 'Карлик Брам и два вышибалы Синдиката',
    inside: 'Хранилище с весами, сейфами, стеллажами с добром и поддельными патентами гильдий',
    priceOrHook: 'Фальшивый пропуск в Анклав: 35 зм',
    preferDistricts: ['market', 'slums', 'harbor', 'craft'],
  },
  {
    title: 'Древний склеп-тайник под мостовой',
    category: 'underground',
    chamberKind: 'cult_sanctum',
    npc: 'Заброшено (следы недавних костров и руны защиты)',
    inside: 'Древняя каменная ротонда катакомб, алтарь, окованные сундуки, следы ритуала',
    priceOrHook: 'Вход через замаскированный люк в переулке. Риск нежити!',
    preferDistricts: ['noble', 'military', 'residential'],
  },
];

export const GM_RUMORS_POOL: string[] = [
  'Уличный проповедник кричит, что под городской лечебницей открылись врата в склеп, и по ночам оттуда ползут тени.',
  'В порту пропала баржа с алхимическим шлаком — говорят, груз ушёл через решётки канализации к «Медному клюву».',
  'Ночная стража получила тайный приказ не заходить в северный коллектор после полуночи — там видели фиолетовое руническое сияние.',
  'В Королевском банке ищут наёмников без лишних вопросов: из нижнего хранилища исчез запечатанный вексель герцога.',
  'Говорят, хозяин «Золотого сурка» приплачивает ассенизаторам за подслушанные разговоры знати через вентиляционные колодцы.',
  'Гильдия магов срочно скупает серебряную пыль — ходят слухи о прорыве нестабильного артефакта в подвале Академии.',
  'В игорном доме на верхнем этаже за одну ночь проиграли купчую на сухой док; теперь порт лихорадит.',
  'Среди рабочих Нижнего города ходят листовки тайной типографии с именами судей, бравших взятки от Синдиката.',
  'На Гладиаторской арене готовят секретный ночной бой с чудовищем, пойманным в болотах за восточными воротами.',
  'В городских термах вчера убили посла торгового дома — но у всех гостей на входе забирали оружие. Ищут отравителя.',
];

export const GM_ENCOUNTERS_POOL: string[] = [
  'Патруль стражи жёстко обыскивает телегу алхимика; одна из склянок падает на брусчатку и шипит едким зелёным дымом.',
  'Из канализационного люка вылезают двое промокших ассенизаторов с фонарём и спешно заталкивают внутрь подозрительный свёрток.',
  'Экипаж знати с гербом несётся по проспекту, распугивая толпу; из окна вылетает запечатанная записка прямо под ноги героям.',
  'Охотники на ведьм с магическим маятником-детектором перекрыли переулок и проверяют прохожих на нелегальные чары.',
  'Пьяный клерк Магистрата громко жалуется на взятки и готов за кружку эля сболтнуть о потайном ходе в Ратушу.',
  'Стая бродячих псов грызётся у мясной лавки; в суматохе ловкий карманник Синдиката тянется к кошельку случайного купца.',
  'Похоронная процессия в чумных масках везёт закрытый гроб к крематорию за стенами — изнутри раздаётся слабый стук.',
  'Фонарщики гильдии меняют алхимические колбы на уличных столбах и спорят о странных царапинах у решётки стока.',
  'Курьер Гильдии купцов с перевязанной рукой ищет вооружённый эскорт до ближайшей таверны за 5 золотых.',
  'Уличный глашатай зачитывает новый указ о комендантском часе после полуночи: каждый без фонаря объявляется вором.',
];

export function rollGmEncounterEvent(): {
  text: string;
  distRoll: number;
  distLabel: string;
  reactRoll: number;
  reactLabel: string;
} {
  const text = GM_ENCOUNTERS_POOL[Math.floor(Math.random() * GM_ENCOUNTERS_POOL.length)];
  const distRoll = 1 + Math.floor(Math.random() * 6);
  const distLabel =
    distRoll === 1
      ? 'Вплотную (5 фт / 1.5 м)'
      : distRoll <= 3
        ? 'Близко (30 фт / 9 м)'
        : distRoll <= 5
          ? 'Средне (90 фт / 27 м)'
          : 'Вдалеке (180+ фт / 55 м)';
  const reactRoll = 2 + Math.floor(Math.random() * 6) + Math.floor(Math.random() * 6);
  const reactLabel =
    reactRoll <= 6
      ? 'Враждебный / Агрессивный'
      : reactRoll <= 8
        ? 'Недоверчивый / Настороженный'
        : reactRoll === 9
          ? 'Нейтральный / Занят делом'
          : reactRoll <= 11
            ? 'Любопытный / Готов к диалогу'
            : 'Дружелюбный / Готов помочь';
  return { text, distRoll, distLabel, reactRoll, reactLabel };
}

/**
 * Создаёт просторный, полностью обставленный, проходимый подземный зал для игроков!
 */
function buildFurnishedChamber(
  id: string,
  code: string,
  title: string,
  kind: SewerChamber['kind'],
  center: Vec2,
  secretId?: string
): SewerChamber {
  const cx = center.x;
  const cy = center.y;
  const props: PropItem[] = [];
  const pillars: Vec2[] = [];
  const torches: Vec2[] = [];
  let w = 14;
  let h = 10;
  let polygon: Polygon;
  let waterPoly: Polygon | undefined;
  let dockPoly: Polygon | undefined;

  if (kind === 'black_market') {
    // ОГРОМНЫЙ ПОДЗЕМНЫЙ ЧЁРНЫЙ РЫНОК (18×12 кл.): 6 лавок, витрины, ящики, бочки, оружейные стойки, столы сделок и факелы!
    w = 18;
    h = 12;
    polygon = ensurePositiveWinding(rectPoly(cx - w * 0.5, cy - h * 0.5, w, h));
    // 4 массивных каменных столба свода
    for (const sx of [-4.6, 4.6]) {
      for (const sy of [-2.8, 2.8]) {
        pillars.push({ x: cx + sx, y: cy + sy });
      }
    }
    // Два ряда торговых лотков чёрного рынка + прилавки с товаром
    for (const ux of [-5.2, 0, 5.2]) {
      props.push({ kind: 'stall', pos: { x: cx + ux, y: cy - 3.6 }, w: 2.5, h: 1.35, angle: 0 });
      props.push({ kind: 'stall', pos: { x: cx + ux, y: cy + 3.6 }, w: 2.5, h: 1.35, angle: Math.PI });
    }
    // Центральный ковёр и стол подпольных переговоров / скупщика
    props.push({ kind: 'rug', pos: { x: cx, y: cy }, w: 4.4, h: 2.8, angle: 0, color: '#6b2838' });
    props.push({ kind: 'negotiation_table', pos: { x: cx, y: cy }, w: 2.8, h: 1.45, angle: 0 });
    // Боковые витрины с диковинками, оружейные стойки, сундуки, бочки и ящики по углам!
    props.push({ kind: 'display_case', pos: { x: cx - 7.6, y: cy - 1.4 }, w: 1.7, h: 0.72, angle: Math.PI * 0.5 });
    props.push({ kind: 'weapon_rack', pos: { x: cx - 7.6, y: cy + 1.5 }, w: 1.8, h: 0.58, angle: Math.PI * 0.5 });
    props.push({ kind: 'shop_counter', pos: { x: cx + 7.5, y: cy }, w: 2.6, h: 0.78, angle: -Math.PI * 0.5 });
    props.push({ kind: 'crate', pos: { x: cx - 7.4, y: cy - 4.4 }, w: 0.95, h: 0.95, angle: 0.1 });
    props.push({ kind: 'crate', pos: { x: cx - 6.3, y: cy - 4.5 }, w: 0.85, h: 0.85, angle: -0.15 });
    props.push({ kind: 'barrel', pos: { x: cx + 7.4, y: cy - 4.4 }, w: 0.78, h: 0.78, angle: 0 });
    props.push({ kind: 'barrel', pos: { x: cx + 7.4, y: cy + 4.4 }, w: 0.78, h: 0.78, angle: 0 });
    props.push({ kind: 'chest', pos: { x: cx - 7.4, y: cy + 4.4 }, w: 1.1, h: 0.68, angle: 0, variant: 'iron' });
    for (const tx of [-7.8, 0, 7.8]) {
      torches.push({ x: cx + tx, y: cy - 5.4 }, { x: cx + tx, y: cy + 5.4 });
    }
  } else if (kind === 'thieves_den') {
    // ЛОГОВО ТЕНЕВОГО СИНДИКАТА / ГИЛЬДИИ ВОРОВ (15×11 кл.): тактическая карта, золото, сейфы, койки, арсенал!
    w = 15.6;
    h = 11.2;
    polygon = ensurePositiveWinding(rectPoly(cx - w * 0.5, cy - h * 0.5, w, h));
    for (const sx of [-3.8, 3.8]) {
      pillars.push({ x: cx + sx, y: cy - 2.4 }, { x: cx + sx, y: cy + 2.4 });
    }
    props.push({ kind: 'rug', pos: { x: cx, y: cy }, w: 4.2, h: 3.0, angle: 0, color: '#3b4a62' });
    props.push({ kind: 'map_table', pos: { x: cx, y: cy }, w: 2.5, h: 1.45, angle: 0 });
    // Сокровищница Синдиката (правая стена)
    props.push({ kind: 'gold_pile', pos: { x: cx + 5.2, y: cy - 2.8 }, w: 2.0, h: 1.55, angle: 0 });
    props.push({ kind: 'safe_vault', pos: { x: cx + 6.4, y: cy }, w: 1.5, h: 0.9, angle: -Math.PI * 0.5 });
    props.push({ kind: 'chest', pos: { x: cx + 6.2, y: cy + 2.8 }, w: 1.15, h: 0.7, angle: -Math.PI * 0.5, variant: 'iron' });
    props.push({ kind: 'chest', pos: { x: cx + 4.5, y: cy + 4.3 }, w: 1.1, h: 0.68, angle: Math.PI, variant: 'iron' });
    // Спальная и тренировочная зона (левая стена)
    props.push({ kind: 'bed', pos: { x: cx - 6.1, y: cy - 3.6 }, w: 1.2, h: 1.85, angle: Math.PI * 0.5, variant: 'slum' });
    props.push({ kind: 'bed', pos: { x: cx - 6.1, y: cy - 1.2 }, w: 1.2, h: 1.85, angle: Math.PI * 0.5, variant: 'slum' });
    props.push({ kind: 'weapon_rack', pos: { x: cx - 6.6, y: cy + 2.4 }, w: 1.8, h: 0.58, angle: Math.PI * 0.5 });
    props.push({ kind: 'training_dummy', pos: { x: cx - 4.2, y: cy + 3.6 }, w: 0.9, h: 0.9, angle: 0 });
    props.push({ kind: 'bookshelf', pos: { x: cx - 1.5, y: cy - 4.6 }, w: 1.8, h: 0.55, angle: 0 });
    props.push({ kind: 'counter', pos: { x: cx + 1.8, y: cy - 4.4 }, w: 2.4, h: 0.7, angle: 0 });
    props.push({ kind: 'barrel', pos: { x: cx - 6.4, y: cy + 4.2 }, w: 0.75, h: 0.75, angle: 0 });
    for (const tx of [-6.8, 0, 6.8]) {
      torches.push({ x: cx + tx, y: cy - 5.0 }, { x: cx + tx, y: cy + 5.0 });
    }
  } else if (kind === 'smuggler_cove') {
    // ТАЙНЫЙ ПРИЧАЛ КОНТРАБАНДИСТОВ (16×11 кл.): подземная заводь, деревянный пирс, кран, ящики и бочки!
    w = 16.4;
    h = 11.4;
    polygon = ensurePositiveWinding(rectPoly(cx - w * 0.5, cy - h * 0.5, w, h));
    // Нижняя половина зала — подземный водный бассейн для лодок контрабандистов!
    waterPoly = ensurePositiveWinding(rectPoly(cx - w * 0.5 + 0.6, cy - 0.4, w - 1.2, h * 0.5 - 0.2));
    // Деревянный причал-настил вдоль кромки подземной воды
    dockPoly = ensurePositiveWinding(rectPoly(cx - w * 0.5 + 1.2, cy - 1.8, w - 2.4, 2.2));
    pillars.push({ x: cx - 5.2, y: cy - 3.6 }, { x: cx + 5.2, y: cy - 3.6 });
    // Грузы контрабандистов на верхней каменной платформе
    props.push({ kind: 'crane', pos: { x: cx - 4.8, y: cy - 1.2 }, w: 2.1, h: 1.6, angle: Math.PI * 0.45 });
    props.push({ kind: 'crate', pos: { x: cx - 1.5, y: cy - 3.8 }, w: 1.0, h: 1.0, angle: 0.12 });
    props.push({ kind: 'crate', pos: { x: cx - 0.3, y: cy - 3.9 }, w: 0.92, h: 0.92, angle: -0.08 });
    props.push({ kind: 'crate', pos: { x: cx + 0.9, y: cy - 3.7 }, w: 0.95, h: 0.95, angle: 0.05 });
    props.push({ kind: 'barrel', pos: { x: cx + 3.2, y: cy - 3.8 }, w: 0.82, h: 0.82, angle: 0 });
    props.push({ kind: 'barrel', pos: { x: cx + 4.1, y: cy - 3.6 }, w: 0.82, h: 0.82, angle: 0 });
    props.push({ kind: 'barrel', pos: { x: cx + 3.6, y: cy - 2.7 }, w: 0.82, h: 0.82, angle: 0 });
    props.push({ kind: 'desk', pos: { x: cx + 6.2, y: cy - 3.6 }, w: 1.6, h: 0.92, angle: 0 });
    props.push({ kind: 'chest', pos: { x: cx - 6.6, y: cy - 3.8 }, w: 1.15, h: 0.7, angle: 0, variant: 'iron' });
    for (const tx of [-7.2, 0, 7.2]) {
      torches.push({ x: cx + tx, y: cy - 5.1 });
    }
    torches.push({ x: cx - 7.2, y: cy + 4.8 }, { x: cx + 7.2, y: cy + 4.8 });
  } else if (kind === 'cult_sanctum') {
    // СВЯТИЛИЩЕ ТАЙНОГО КУЛЬТА / ДРЕВНИЙ СКЛЕП (14×14 кл., 8-угольная катакомбная ротонда!)
    w = 14.0;
    h = 14.0;
    polygon = ensurePositiveWinding(circlePoly(center, 7.0, 8));
    // 8 колонн по внутреннему кольцу + сияющий фиолетовый ритуальный круг + каменный алтарь!
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
      pillars.push({ x: cx + Math.cos(a) * 4.8, y: cy + Math.sin(a) * 4.8 });
      torches.push({ x: cx + Math.cos(a) * 5.9, y: cy + Math.sin(a) * 5.9 });
    }
    props.push({ kind: 'arcane_circle', pos: { x: cx, y: cy }, w: 4.8, h: 4.8, angle: 0 });
    props.push({ kind: 'altar', pos: { x: cx, y: cy - 3.8 }, w: 2.4, h: 1.15, angle: 0 });
    props.push({ kind: 'lectern', pos: { x: cx + 2.2, y: cy - 3.4 }, w: 0.9, h: 0.9, angle: 0.4 });
    props.push({ kind: 'pew', pos: { x: cx - 2.6, y: cy + 3.4 }, w: 2.2, h: 0.58, angle: -0.25 });
    props.push({ kind: 'pew', pos: { x: cx + 2.6, y: cy + 3.4 }, w: 2.2, h: 0.58, angle: 0.25 });
    props.push({ kind: 'bookshelf', pos: { x: cx - 4.6, y: cy - 1.2 }, w: 1.7, h: 0.54, angle: Math.PI * 0.5 });
    props.push({ kind: 'chest', pos: { x: cx + 4.6, y: cy - 1.2 }, w: 1.1, h: 0.68, angle: -Math.PI * 0.5, variant: 'iron' });
  } else if (kind === 'cistern_hall') {
    // БОЛЬШАЯ ВОДОСБОРНАЯ ЦИСТЕРНА ПОД ПЛОЩАДЬЮ (13×13 кл.): круглое подземное озеро + каменные мостки + колонны!
    w = 13.2;
    h = 13.2;
    polygon = ensurePositiveWinding(circlePoly(center, 6.6, 8));
    waterPoly = ensurePositiveWinding(circlePoly(center, 4.2, 16));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      pillars.push({ x: cx + Math.cos(a) * 4.9, y: cy + Math.sin(a) * 4.9 });
      if (i % 2 === 0) torches.push({ x: cx + Math.cos(a) * 5.8, y: cy + Math.sin(a) * 5.8 });
    }
    props.push({ kind: 'crate', pos: { x: cx - 4.8, y: cy - 2.2 }, w: 0.9, h: 0.9, angle: 0.2 });
    props.push({ kind: 'barrel', pos: { x: cx + 4.8, y: cy + 2.2 }, w: 0.8, h: 0.8, angle: 0 });
  } else {
    // ПОДПОЛЬНАЯ ЛАБОРАТОРИЯ / НЕЛЕГАЛЬНЫЙ ХИРУРГ / КЛУБ (13×10 кл.)
    w = 13.2;
    h = 9.8;
    polygon = ensurePositiveWinding(rectPoly(cx - w * 0.5, cy - h * 0.5, w, h));
    pillars.push({ x: cx - 3.6, y: cy - 2.2 }, { x: cx + 3.6, y: cy - 2.2 });
    const low = title.toLowerCase();
    if (low.includes('хирург') || low.includes('ланцет')) {
      props.push({ kind: 'surgical_table', pos: { x: cx, y: cy }, w: 2.2, h: 1.15, angle: 0 });
      props.push({ kind: 'bed', pos: { x: cx - 4.6, y: cy + 2.4 }, w: 1.2, h: 1.85, angle: 0, variant: 'hospital' });
      props.push({ kind: 'bed', pos: { x: cx - 2.6, y: cy + 2.4 }, w: 1.2, h: 1.85, angle: 0, variant: 'hospital' });
      props.push({ kind: 'folding_screen', pos: { x: cx - 1.2, y: cy + 2.2 }, w: 1.8, h: 0.55, angle: Math.PI * 0.5 });
      props.push({ kind: 'filing_cabinet', pos: { x: cx + 4.8, y: cy - 3.6 }, w: 1.8, h: 0.56, angle: 0 });
      props.push({ kind: 'washstand', pos: { x: cx + 5.2, y: cy }, w: 1.0, h: 0.72, angle: -Math.PI * 0.5 });
      props.push({ kind: 'desk', pos: { x: cx + 4.2, y: cy + 2.8 }, w: 1.6, h: 0.9, angle: Math.PI });
    } else if (low.includes('клуб') || low.includes('кость')) {
      props.push({ kind: 'rug', pos: { x: cx, y: cy }, w: 5.2, h: 3.4, angle: 0, color: '#6b2232' });
      props.push({ kind: 'roulette_table', pos: { x: cx - 1.6, y: cy }, w: 2.3, h: 1.55, angle: 0 });
      props.push({ kind: 'gaming_table', pos: { x: cx + 2.2, y: cy }, w: 1.9, h: 1.9, angle: 0 });
      props.push({ kind: 'counter', pos: { x: cx, y: cy - 3.6 }, w: 3.0, h: 0.76, angle: 0 });
      props.push({ kind: 'sofa', pos: { x: cx - 4.8, y: cy + 2.8 }, w: 1.9, h: 0.78, angle: 0 });
      props.push({ kind: 'sofa', pos: { x: cx + 4.4, y: cy + 2.8 }, w: 1.9, h: 0.78, angle: 0 });
    } else {
      // Алхимическая / магическая подпольная лаборатория
      props.push({ kind: 'alembic', pos: { x: cx - 1.2, y: cy }, w: 1.75, h: 1.25, angle: 0 });
      props.push({ kind: 'cauldron', pos: { x: cx + 1.8, y: cy }, w: 1.2, h: 1.2, angle: 0 });
      props.push({ kind: 'workbench', pos: { x: cx - 4.8, y: cy - 3.4 }, w: 2.0, h: 0.82, angle: 0 });
      props.push({ kind: 'bookshelf', pos: { x: cx + 4.6, y: cy - 3.6 }, w: 1.8, h: 0.55, angle: 0 });
      props.push({ kind: 'display_case', pos: { x: cx + 5.2, y: cy + 0.5 }, w: 1.5, h: 0.65, angle: -Math.PI * 0.5 });
      props.push({ kind: 'desk', pos: { x: cx - 4.2, y: cy + 2.8 }, w: 1.6, h: 0.9, angle: Math.PI });
      props.push({ kind: 'cast_iron_stove', pos: { x: cx + 4.8, y: cy + 3.2 }, w: 1.0, h: 1.0, angle: 0 });
    }
    for (const tx of [-5.6, 0, 5.6]) {
      torches.push({ x: cx + tx, y: cy - 4.2 }, { x: cx + tx, y: cy + 4.2 });
    }
  }

  return {
    id,
    code,
    title,
    kind,
    polygon,
    center: { x: cx, y: cy },
    width: w,
    height: h,
    rotation: 0,
    waterPoly,
    dockPoly,
    props,
    pillars,
    torches,
    secretId,
  };
}

/**
 * Генерирует ПОЛНОЦЕННУЮ ИГРОВУЮ ПОДЗЕМНУЮ КАРТУ КАНАЛИЗАЦИИ (v76):
 * - Широкие сводчатые каменные коллекторы (4.2 кл.) с боковыми мостками для игроков и центральным каналом стоков,
 * - Каменные мостики через каналы, люки-лестницы на поверхность и решётки сброса в воду,
 * - Крупные проходимые подземные залы (Чёрный рынок, Логово Синдиката, Причал контрабандистов, Святилище культа, Подпольные лаборатории и Цистерны),
 *   где игроки могут буквально ходить, сражаться и торговать!
 */
export function generateSewersAndSecrets(
  config: CityConfig,
  wallInnerPoly: Polygon,
  roads: Road[],
  plazas: Plaza[],
  districts: District[],
  buildings: Building[],
  river: RiverData | null,
  sea: SeaData | null,
  rng: RNG
): CitySewerNetwork {
  const W = config.gridWidth;
  const H = config.gridHeight;
  const tunnels: SewerTunnel[] = [];
  const nodes: SewerNode[] = [];
  const bridges: SewerBridge[] = [];
  const chambers: SewerChamber[] = [];
  const pipes: SewerPipeSpout[] = [];
  const secretLocations: SecretLocation[] = [];
  const hydrologyNote = river
    ? 'Сброс стоков: через решётки-коллекторы в реку (люки по главным улицам).'
    : sea
      ? 'Сброс стоков: магистральный коллектор выведен в морскую бухту за набережной.'
      : 'Сухой город (без реки/моря): стоки сходятся в глубокую дренажную цистерну-отстойник под площадью.';

  const mainUrbanRoads = roads.filter(
    (r) =>
      (r.tier === 'main' || r.tier === 'street') &&
      !r.id.startsWith('r_port_') &&
      r.points.length >= 2 &&
      r.points.some((p) => pointInPoly(p, wallInnerPoly))
  );

  // 1. Большие водосборные цистерны под главными площадями!
  for (let i = 0; i < Math.min(2, plazas.length); i++) {
    const pl = plazas[i];
    if (!pointInPoly(pl.center, wallInnerPoly)) continue;
    nodes.push({
      id: `sw_cistern_${i}`,
      pos: { ...pl.center },
      kind: 'cistern',
      radius: 3.4,
      label: i === 0 ? 'Большая Центральная Цистерна' : `Водосборный узел #${i + 1}`,
    });
    chambers.push(
      buildFurnishedChamber(
        `ch_cistern_${i}`,
        `Ц-${i + 1}`,
        i === 0 ? 'Большая Центральная Цистерна' : `Водосборная Цистерна #${i + 1}`,
        'cistern_hall',
        pl.center
      )
    );
  }

  // 2. Широкие проходимые сводчатые коллекторы под основными проспектами + ветки + каменные мостики!
  const usedRoadIds = new Set<string>();
  let tunnelSeq = 0;
  let manholeSeq = 0;

  const isWetPt = (p: Vec2): boolean => {
    if (river && river.waterPolys.some((wp) => pointInPoly(p, wp))) return true;
    if (sea && pointInPoly(p, sea.waterPoly)) return true;
    return false;
  };

  for (const r of mainUrbanRoads) {
    if (usedRoadIds.has(r.id)) continue;
    const isMain = r.tier === 'main';
    if (!isMain && !rng.chance(0.40)) continue;

    const clipped: Vec2[] = [];
    for (const p of r.points) {
      if (pointInPoly(p, wallInnerPoly) && !isWetPt(p)) {
        clipped.push(p);
      } else if (clipped.length >= 2) {
        if (isWetPt(p)) {
          const lastDry = clipped[clipped.length - 1];
          if (!nodes.some((n) => dist(n.pos, lastDry) < 4.5)) {
            nodes.push({
              id: `sw_out_${nodes.length}`,
              pos: { ...lastDry },
              kind: 'outfall',
              radius: 1.35,
              label: 'Решётка сброса коллектора в воду',
            });
          }
        }
        break;
      }
    }

    if (clipped.length < 2) continue;
    let totalLen = 0;
    for (let i = 0; i < clipped.length - 1; i++) totalLen += dist(clipped[i], clipped[i + 1]);
    if (totalLen < 9.0) continue;

    usedRoadIds.add(r.id);
    const tWidth = isMain ? 4.2 : 3.2;
    tunnels.push({
      id: `sw_t_${tunnelSeq++}`,
      kind: isMain ? 'main_collector' : 'branch',
      width: tWidth,
      points: clipped,
      label: isMain ? 'Главный сводчатый коллектор' : 'Квартальный коллектор',
    });

    // Расставляем люки-лестницы наверх и арочные каменные мостики через сточный канал!
    let accManhole = 8.0;
    let accBridge = 5.0;
    for (let i = 0; i < clipped.length - 1; i++) {
      const a = clipped[i];
      const b = clipped[i + 1];
      const segL = dist(a, b);
      accManhole += segL;
      accBridge += segL;

      if (accBridge >= 16.0 && segL >= 1.2) {
        accBridge = 0;
        const bp = lerp(a, b, 0.5);
        if (!bridges.some((br) => dist(br.pos, bp) < 10.0) && !chambers.some((ch) => dist(ch.center, bp) < 8.0)) {
          const tAng = angleOf(sub(b, a));
          const isPlank = (bridges.length % 2 === 1);
          bridges.push({
            pos: bp,
            angle: tAng,
            width: isPlank ? 1.15 : 1.55,
            length: tWidth * 0.88,
            kind: isPlank ? 'plank' : 'stone',
          });
        }
      }

      if (accManhole >= 24.0) {
        accManhole = 0;
        if (!nodes.some((n) => dist(n.pos, b) < 10.0)) {
          nodes.push({
            id: `sw_mh_${manholeSeq++}`,
            pos: { ...b },
            kind: 'manhole',
            radius: 0.78,
            label: `Люк-лестница #${manholeSeq} (выход на улицу)`,
          });
        }
      } else if (segL >= 1.5 && rng.chance(0.24)) {
        // Боковая чугунная сливная труба, впадающая в канал стоков (как на референсе Eldritch Arcanum!)
        const segDir = norm(sub(b, a));
        const sideN = scale(perp(segDir), rng.chance(0.5) ? 1 : -1);
        const spoutPt = add(lerp(a, b, 0.5), scale(sideN, tWidth * 0.44));
        if (!pipes.some((pp) => dist(pp.pos, spoutPt) < 6.5)) {
          pipes.push({
            pos: spoutPt,
            angle: angleOf(scale(sideN, -1)),
            width: 0.58,
          });
        }
      }
    }
  }

  const nearestSewerPt = (pt: Vec2): Vec2 | null => {
    let best: Vec2 | null = null;
    let bestD = Infinity;
    for (const t of tunnels) {
      for (const p of t.points) {
        const d = dist(pt, p);
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
    }
    return bestD < 64 ? best : null;
  };

  // 3. ПРОХОДИМЫЕ ПОДЗЕМНЫЕ ЗАЛЫ ДЛЯ СКРЫТЫХ ЛОКАЦИЙ (Чёрный рынок, Синдикат, Контрабандисты, Культ, Лаборатории!)
  const shuffledTemplates = rng.shuffle(SECRET_TEMPLATES);
  let tplCursor = 0;
  let secSeq = 1;
  const usedBuildingIds = new Set<string>();

  const canPlaceChamberAt = (pt: Vec2, minGap = 17.5): boolean => {
    if (pt.x < 12 || pt.x > W - 12 || pt.y < 12 || pt.y > H - 12) return false;
    return !chambers.some((ch) => dist(ch.center, pt) < minGap);
  };

  // Приоритет #1: если есть Гильдия воров — строим под ней просторный штаб Синдиката!
  const thievesGuild = buildings.find((b) => b.type === 'thieves_guild');
  if (thievesGuild) {
    const tc = polyCentroid(thievesGuild.footprint);
    const tDist = districts.find((d) => d.id === thievesGuild.districtId);
    const secId = 'sec_thieves_hq';
    const chId = 'ch_thieves_hq';
    const code = `${tDist?.code ?? 'ТГ'}-С0`;
    const ch = buildFurnishedChamber(chId, code, 'Штаб Теневого Синдиката', 'thieves_den', tc, secId);
    chambers.push(ch);

    const swPt = nearestSewerPt(tc);
    if (swPt && dist(tc, swPt) >= 3.0) {
      const elbow: Vec2 = { x: tc.x, y: swPt.y };
      tunnels.push({
        id: `sw_sec_${tunnelSeq++}`,
        kind: 'secret_passage',
        width: 2.3,
        points: [tc, elbow, swPt],
        label: 'Потайной ход: Штаб Синдиката',
      });
    }
    nodes.push({ id: `sw_sh_hq`, pos: tc, kind: 'secret_hatch', radius: 0.85, label: 'Потайной спуск (Штаб Синдиката)' });
    secretLocations.push({
      id: secId,
      code,
      districtId: thievesGuild.districtId,
      title: `${thievesGuild.location.title} (Подземный штаб)`,
      category: 'underground',
      pos: tc,
      buildingId: thievesGuild.id,
      chamberId: chId,
      npc: '«Мастер Ключей» (глава Синдиката)',
      inside: 'Тактическая карта патрулей, стальные сейфы, золото, койки, оружейная и ходы в коллекторы',
      priceOrHook: 'Вход только по жетону гильдии. Несанкционированный грабёж карается смертью.',
      connectedToSewer: true,
      discovered: false,
    });
  }

  // Приоритет #2: Гарантируем главные знаковые подземные локации (Чёрный рынок, Контрабандисты, Культ, Хирург/Лаборатория)!
  for (const d of districts) {
    const distBuildings = buildings.filter(
      (b) => b.districtId === d.id && !b.isLandmark && !usedBuildingIds.has(b.id)
    );
    if (distBuildings.length === 0) continue;

    const desired = distBuildings.length >= 6 ? 2 : 1;
    let placedHere = 0;

    for (let attempt = 0; attempt < desired * 5 && placedHere < desired; attempt++) {
      if (secretLocations.length >= 9) break;
      const candB = rng.pick(distBuildings);
      if (usedBuildingIds.has(candB.id)) continue;

      const bCen = polyCentroid(candB.footprint);
      if (!canPlaceChamberAt(bCen, 17.5)) continue;

      let tpl = shuffledTemplates.find(
        (t) =>
          t.preferDistricts.includes(d.type) &&
          !secretLocations.some((s) => s.title === t.title)
      );
      if (!tpl) {
        tpl = shuffledTemplates[tplCursor % shuffledTemplates.length];
        tplCursor++;
      }

      usedBuildingIds.add(candB.id);
      const secId = `sec_loc_${secSeq}`;
      const chId = `ch_sec_${secSeq}`;
      const code = `${d.code}-С${placedHere + 1}`;
      secSeq++;

      // Создаём полноценный просторный проходимый подземный зал для этой скрытой локации!
      const chamber = buildFurnishedChamber(chId, code, tpl.title, tpl.chamberKind, bCen, secId);
      chambers.push(chamber);

      const swPt = nearestSewerPt(bCen);
      if (swPt && dist(bCen, swPt) >= 2.5) {
        const elbow: Vec2 = { x: swPt.x, y: bCen.y };
        tunnels.push({
          id: `sw_sec_loc_${tunnelSeq++}`,
          kind: 'secret_passage',
          width: 2.2,
          points: [bCen, elbow, swPt],
          label: `Подземный проход: ${tpl.title}`,
        });
      }
      nodes.push({
        id: `sw_sh_${nodes.length}`,
        pos: bCen,
        kind: 'secret_hatch',
        radius: 0.82,
        label: `Потайной вход: ${tpl.title}`,
      });

      secretLocations.push({
        id: secId,
        code,
        districtId: d.id,
        title: tpl.title,
        category: tpl.category,
        pos: bCen,
        buildingId: candB.id,
        chamberId: chId,
        npc: tpl.npc,
        inside: tpl.inside,
        priceOrHook: tpl.priceOrHook,
        connectedToSewer: Boolean(swPt),
        discovered: false,
      });
      placedHere++;
    }
  }

  // 4. Потайные ходы от Замка / Тюрьмы / Банка / Госпиталя напрямую в канализацию!
  const secretHostTypes = new Set(['prison', 'castle', 'royal_palace', 'bank', 'hospital']);
  for (const b of buildings) {
    if (!secretHostTypes.has(b.type)) continue;
    const bc = polyCentroid(b.footprint);
    const swPt = nearestSewerPt(bc);
    if (!swPt || dist(bc, swPt) < 3.0) continue;
    const midElbow: Vec2 = { x: bc.x, y: swPt.y };
    tunnels.push({
      id: `sw_sec_b_${tunnelSeq++}`,
      kind: 'secret_passage',
      width: 2.1,
      points: [bc, midElbow, swPt],
      label: `Потайной ход: ${b.location.title}`,
    });
    nodes.push({
      id: `sw_hatch_b_${nodes.length}`,
      pos: bc,
      kind: 'secret_hatch',
      radius: 0.78,
      label: `Тайный лаз (${b.location.title})`,
    });
  }

  // Если у города есть выход к морю — прокладываем главный коллектор сброса от ближайшего узла к морской набережной!
  if (sea && sea.coastLine.length >= 4 && tunnels.length > 0) {
    const seaOutPt = sea.coastLine[Math.floor(sea.coastLine.length * 0.35)];
    const nearSw = nearestSewerPt(seaOutPt);
    if (nearSw && dist(nearSw, seaOutPt) < 75 && dist(nearSw, seaOutPt) > 4.0) {
      const midE: Vec2 = { x: nearSw.x, y: seaOutPt.y };
      tunnels.push({
        id: `sw_sea_outfall`,
        kind: 'main_collector',
        width: 4.0,
        points: [nearSw, midE, seaOutPt],
        label: 'Главный морской сбросной коллектор',
      });
      nodes.push({
        id: `sw_sea_grate`,
        pos: seaOutPt,
        kind: 'outfall',
        radius: 1.45,
        label: 'Морская решётка сброса канализации (проход контрабандистов)',
      });
    }
  }

  // Если город сухой (нет реки и нет моря) — переименовываем главную цистерну в дренажный отстойник!
  if (!river && !sea && chambers.length > 0 && chambers[0].kind === 'cistern_hall') {
    chambers[0].title = 'Главная Дренажная Цистерна-Отстойник';
  }

  void clamp;
  return { tunnels, nodes, bridges, chambers, pipes, hydrologyNote, secretLocations };
}
