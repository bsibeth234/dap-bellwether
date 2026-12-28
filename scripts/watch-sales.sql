-- Watches sold, per listing and paying wallet. Run: npm run watch:sales
-- A wallet is a one way hash. Our own test wallets appear here too: take them out before counting buyers.
-- Unconfirmed is a payment the payment service never confirmed. It is not a sale.
SELECT listing, rail, settlement, COALESCE(payer_hash, 'unknown') AS wallet, COUNT(*) AS watches,
       MIN(created_at) AS first_sold, MAX(created_at) AS last_sold
  FROM watches
 GROUP BY listing, rail, settlement, wallet
 ORDER BY last_sold DESC;
