// Deployment settings. The database belongs to the Telegram bot
// (github.com/Quantelteam/SilkRoad); the site only reads its listings_public view.
// Until supabaseAnonKey is set, the site runs on the example listings in
// data/demo-listings.json and says so at the top of the page.
//
// The anon key is public by design: the bot's Row Level Security limits it to
// reading listings_public and parts. Never put the service-role key here.
export const config = {
  supabaseUrl: 'https://oikyjgdaogqojhcjkrrd.supabase.co',
  supabaseAnonKey: 'sb_publishable_vYAIQYtIKObcfOQsIV4ahg_Gb0wa9fa', // publishable key: read-only by RLS, safe to ship
  botUsername: 'almasu_ex_bot', // Telegram bot that teams post through, without the @
  // STEMShop partnership: free stock by part number (the bot's api/stock reads their CRM)
  // and where "buy new" links go, with the part number appended.
  shopStockUrl: 'https://silkroad-bot.vercel.app/api/stock',
  shopSearchUrl: 'https://www.stemshop.kz/search?q=',
  // Catalog "notify me" links open the bot's part alerts; on once supabase/alerts_reviews.sql is applied.
  alertsEnabled: true,
  // Posting from the website (sell.html): the bot's api/web checks the Google sign-in and writes the listing.
  webApiUrl: 'https://silkroad-bot.vercel.app/api/web',
};
