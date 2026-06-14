/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.up = function(knex) {
  return knex.schema
    // Merchants table
    .createTable('merchants', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.string('business_name').notNullable();
      table.string('business_email').unique().notNullable();
      table.string('business_phone').notNullable();
      table.string('business_registration_number').unique();
      table.string('business_address').notNullable();
      table.string('business_type').notNullable(); // individual, partnership, limited, ngo
      table.string('country').notNullable().defaultTo('KE');
      table.string('currency').notNullable().defaultTo('KES');
      table.jsonb('business_documents'); // store document references
      table.string('kyb_status').defaultTo('pending'); // pending, approved, rejected
      table.text('kyb_notes');
      table.string('api_key').unique();
      table.string('api_secret');
      table.boolean('sandbox_mode').defaultTo(true);
      table.boolean('live_mode').defaultTo(false);
      table.decimal('transaction_fee_percentage', 5, 2).defaultTo(2.5);
      table.decimal('fixed_fee_amount', 10, 2).defaultTo(0);
      table.jsonb('webhook_urls');
      table.jsonb('settings');
      table.boolean('active').defaultTo(true);
      table.timestamps(true, true);
    })
    
    // Merchant users table (for dashboard access)
    .createTable('merchant_users', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.string('email').unique().notNullable();
      table.string('password_hash').notNullable();
      table.string('full_name').notNullable();
      table.string('phone').notNullable();
      table.string('role').defaultTo('owner'); // owner, admin, user
      table.boolean('two_factor_enabled').defaultTo(false);
      table.string('two_factor_secret');
      table.timestamp('last_login');
      table.boolean('active').defaultTo(true);
      table.timestamps(true, true);
    })
    
    // Corporate clients table
    .createTable('corporate_clients', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.string('company_name').notNullable();
      table.string('company_email').notNullable();
      table.string('company_phone').notNullable();
      table.string('company_registration').unique().notNullable();
      table.string('tax_id').unique();
      table.string('company_address').notNullable();
      table.string('contact_person').notNullable();
      table.string('contact_email').notNullable();
      table.string('contact_phone').notNullable();
      table.decimal('credit_limit', 15, 2).defaultTo(0);
      table.decimal('outstanding_balance', 15, 2).defaultTo(0);
      table.string('payment_terms').defaultTo('NET30'); // NET30, NET60, NET90
      table.integer('grace_period_days').defaultTo(7);
      table.string('kyb_status').defaultTo('pending');
      table.jsonb('kyb_documents');
      table.decimal('risk_score', 3, 2).defaultTo(5.0); // 1-10 scale
      table.boolean('active').defaultTo(true);
      table.timestamps(true, true);
    })
    
    // Transactions table
    .createTable('transactions', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.string('reference').unique().notNullable();
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.uuid('corporate_client_id').references('id').inTable('corporate_clients').onDelete('SET NULL');
      table.decimal('amount', 15, 2).notNullable();
      table.string('currency', 3).notNullable();
      table.string('payment_method').notNullable(); // card, mobile_money, bank_transfer, terms
      table.string('payment_provider'); // mpesa, visa, mastercard, etc.
      table.string('status').notNullable(); // pending, processing, completed, failed, refunded
      table.string('type').notNullable(); // payment, refund, payout
      table.text('description');
      table.jsonb('customer_details');
      table.jsonb('payment_details');
      table.jsonb('metadata');
      table.string('external_reference'); // provider transaction ID
      table.decimal('fee_amount', 10, 2).defaultTo(0);
      table.timestamp('processed_at');
      table.timestamp('settled_at');
      table.text('failure_reason');
      table.jsonb('risk_assessment');
      table.timestamps(true, true);
    })
    
    // Invoices table (for pay-on-terms)
    .createTable('invoices', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.string('invoice_number').unique().notNullable();
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.uuid('corporate_client_id').references('id').inTable('corporate_clients').onDelete('CASCADE');
      table.uuid('transaction_id').references('id').inTable('transactions').onDelete('SET NULL');
      table.decimal('amount', 15, 2).notNullable();
      table.string('currency', 3).notNullable();
      table.text('description');
      table.jsonb('line_items');
      table.date('issue_date').notNullable();
      table.date('due_date').notNullable();
      table.string('status').defaultTo('pending'); // pending, sent, viewed, paid, overdue, cancelled
      table.string('po_number'); // client's purchase order number
      table.decimal('paid_amount', 15, 2).defaultTo(0);
      table.jsonb('payment_schedule'); // for partial payments
      table.string('pdf_url');
      table.timestamp('sent_at');
      table.timestamp('viewed_at');
      table.timestamp('paid_at');
      table.timestamps(true, true);
    })
    
    // Wallets table
    .createTable('wallets', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.string('currency', 3).notNullable();
      table.decimal('available_balance', 15, 2).defaultTo(0);
      table.decimal('pending_balance', 15, 2).defaultTo(0);
      table.decimal('reserved_balance', 15, 2).defaultTo(0);
      table.jsonb('settlement_bank_details');
      table.string('settlement_schedule').defaultTo('daily'); // daily, weekly, monthly
      table.boolean('auto_settlement').defaultTo(true);
      table.decimal('minimum_settlement_amount', 10, 2).defaultTo(100);
      table.timestamps(true, true);
      table.unique(['merchant_id', 'currency']);
    })
    
    // Settlement transactions
    .createTable('settlements', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.uuid('wallet_id').references('id').inTable('wallets').onDelete('CASCADE');
      table.string('reference').unique().notNullable();
      table.decimal('amount', 15, 2).notNullable();
      table.string('currency', 3).notNullable();
      table.string('status').defaultTo('pending'); // pending, processing, completed, failed
      table.jsonb('bank_details');
      table.string('external_reference'); // bank transaction ID
      table.timestamp('initiated_at').defaultTo(knex.fn.now());
      table.timestamp('completed_at');
      table.text('failure_reason');
      table.timestamps(true, true);
    })
    
    // Fraud detection logs
    .createTable('fraud_logs', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('transaction_id').references('id').inTable('transactions').onDelete('CASCADE');
      table.string('rule_triggered').notNullable();
      table.decimal('risk_score', 3, 2).notNullable();
      table.string('action_taken').notNullable(); // allow, flag, block
      table.jsonb('details');
      table.string('ip_address');
      table.string('user_agent');
      table.jsonb('device_fingerprint');
      table.timestamps(true, true);
    })
    
    // API access logs
    .createTable('api_logs', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.string('endpoint').notNullable();
      table.string('method').notNullable();
      table.integer('status_code').notNullable();
      table.text('request_body');
      table.text('response_body');
      table.integer('response_time_ms');
      table.string('ip_address');
      table.string('user_agent');
      table.timestamps(true, true);
    })
    
    // Webhooks table
    .createTable('webhooks', (table) => {
      table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
      table.uuid('merchant_id').references('id').inTable('merchants').onDelete('CASCADE');
      table.string('event_type').notNullable();
      table.string('url').notNullable();
      table.jsonb('payload').notNullable();
      table.string('status').defaultTo('pending'); // pending, sent, failed
      table.integer('attempts').defaultTo(0);
      table.integer('max_attempts').defaultTo(5);
      table.timestamp('next_attempt_at');
      table.text('last_error');
      table.timestamps(true, true);
    });
};

/**
 * @param { import("knex").Knex } knex
 * @returns { Promise<void> }
 */
exports.down = function(knex) {
  return knex.schema
    .dropTableIfExists('webhooks')
    .dropTableIfExists('api_logs')
    .dropTableIfExists('fraud_logs')
    .dropTableIfExists('settlements')
    .dropTableIfExists('wallets')
    .dropTableIfExists('invoices')
    .dropTableIfExists('transactions')
    .dropTableIfExists('corporate_clients')
    .dropTableIfExists('merchant_users')
    .dropTableIfExists('merchants');
};