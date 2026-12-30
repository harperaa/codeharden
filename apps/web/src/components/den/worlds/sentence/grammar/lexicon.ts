/**
 * Just enough English to tell what kind of phrase a title is. It never has to be complete: a title
 * these words don't settle is quoted instead of bent into the sentence (`titles.ts`).
 */
const set = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));

/** First words that make a title an instruction: "Show delivery dates at checkout". */
export const ACTS = set(`
  accept add adjust adopt align allow announce apply archive ask assign attach avoid batch block bring build
  bump cancel catch change check choose clarify clean clear close collapse combine compress configure confirm
  connect convert copy correct create cut debounce decide default define delete describe detect disable drop
  email enable encrypt enforce ensure establish expand explain expose extend extract fetch fill find finish fix
  fold follow format gather generate get give group guard handle hide highlight host implement improve include
  increase inline install integrate introduce investigate invite join keep label let limit localise localize lock
  lower make mark measure merge migrate minify mirror mock move mute normalise normalize notify offer omit open
  optimise optimize persist pin polish prefill preload prepare prevent print protect prune publish pull push put
  raise read record redesign redirect reduce refactor refresh reject release reload remember remind remove rename
  render reorder repair replace require reset resize resolve respect restore restrict retry return reuse revert
  rewrite round run save scope secure send separate serve set shorten show silence simplify skip speed split start
  stop store stream strip style submit suggest support surface swap switch sync tell throttle tidy tighten
  translate trim turn unify unlock update upgrade upload use validate verify warn wire wrap write`);

/** First words that are an instruction only before "the", "a" and their kind: "List the shortcuts". */
export const PERHAPS_ACTS = set(`
  cache design display document edit end export filter flag import link list load log map match name order page
  pay plan post queue rate report rest review search share ship sort sound stage star state test time track type
  view watch work`);

export const DETERMINERS = set(`
  a an the all any each every our your their its his her my this that these those when what how where who both
  more fewer less only new`);

/** Words after which a title is a whole clause: "Search misses words with accents". */
export const CLAUSE_VERBS = set(`
  appear appears are blinks blocks breaks cannot can't closes collapses comes contains counts covers crashes cuts
  disappear disappears do does doesn't don't doubles drops duplicates expire expires fail fails fall falls flicker
  flickers forget forgets freeze freezes gets goes hang hangs has have hides ignore ignores is isn't aren't jump
  jumps keeps lag lags leak leaks lose loses load loads looks loops miss misses moves needs never open opens
  overflow overflows overlap overlaps point points prints reloads renders repeats resets returns reverts round
  rounds runs saves says scroll scrolls sends show shows shrinks skips stay stays stop stops takes throw throws time
  times truncates turns vanish vanishes was were won't work works`);

/** Words that join the parts of a noun phrase: "Rate limits for public endpoints". */
export const JOINERS = set(
  "for at in with without on of as to when from under across per between during after before into and",
);
const PREPOSITIONS = set(
  "for of at with without from under across per between during after before",
);
export const isPreposition = (word: string) => PREPOSITIONS.has(word);

/** Everyday words of this work: one of them is enough to trust a short title as an English noun phrase. */
export const NOUNS = set(`
  access account accounts activity address addresses admin alert alerts analytics animation api app archive
  attachments audio audit avatar backup badge banner billing bookmarks budget bugs button buttons cache calendar
  card cards cart carts category chart charts chat checkout client code codes colour color colours colors comments
  config content cookie counter coupon customer dark dashboard data database date dates delivery deploy details
  dialog discount discounts docs domain download drafts drag draft editor email emails empty endpoint endpoints
  error errors events export favourites favorites feed field fields file files filter filters folder font footer
  form forms friends gallery gift grid guide handling header health help history home icon icons images import
  inbox index input invites invoice invoices items key keyboard keys label labels landing language layout light
  limits link links list lists loading log login logs map maps menu messages metrics mobile mode modes name names
  navigation notes notification notifications offline onboarding option options order orders page pages pagination
  paging panel password payment payments performance permissions phone photo photos picker pipeline plans policy
  popup preferences prices preview pricing print privacy product products profile profiles progress projects
  promo queue rate reader receipts recipes recovery redirects refund refunds reminders reports request requests
  responsive results reviews roles rules saved schedule screen screens search security server session sessions
  settings share sharing shipping shortcuts sidebar signup sorting sound speed state states stats status stock
  storage store styles subscription support sync table tables tabs tags tasks team templates test tests text theme
  themes timeline timer times titles todo token tokens tooltips totals tracking translations uploads user users
  validation version video videos view views warnings webhook webhooks widget wish wishlist wrapping zoom`);

/** Small words of other languages people write titles in. One is enough to leave a title alone. */
export const OTHER_LANGUAGES = set(`
  der das den dem des ein eine einen einer für und mit nicht ist sind beim im zum zur auf von aus bei nach über
  wenn wird werden sich auch noch bitte neue neuen neuer le les du une pour avec dans sur est sont ajouter el los
  las para con del gli della che di não uma com och att för på het een voor niet van naar bij toevoegen añadir
  agregar aggiungere adicionar lägg hinzufügen ändern entfernen anzeigen`);
