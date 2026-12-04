'use strict';

const databaseUrl = process.env.DATABASE_URL
  || process.env.POSTGRES_URL
  || process.env.POSTGRES_PRISMA_URL
  || process.env.POSTGRES_URL_NON_POOLING;

if (!databaseUrl && process.env.NODE_ENV === 'production') {
  throw new Error('Production requires a Supabase/PostgreSQL connection string.');
}

module.exports = databaseUrl
  ? require('./db/postgres')
  : require('./db/sqlite');
