// Fill these two values in from Supabase > Project Settings > API Keys (README, step 3).
// The key below is the PUBLIC (publishable / anon) key — it's safe to put in a website.
// Never put the "secret" / "service_role" key here.
export const CONFIG = {
  SUPABASE_URL: 'https://xviivlqvllwwlcturyzd.supabase.co',
  SUPABASE_KEY: 'sb_publishable_O-joxMY0OzGUiFGZ05yjqg_Oz2Bdu2h',

  APP_NAME: 'Wrapped',
  PRICE_BANDS: [30, 100, 200], // sections: Under $30 · $30–$99 · $100–$199 · $200+
  CURRENCY: 'CAD',
  LOCALE: 'en-CA',
};
