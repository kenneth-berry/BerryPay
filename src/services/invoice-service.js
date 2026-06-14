const { getDatabase } = require('../database/connection');
const { logger } = require('../utils/logger');

class InvoiceService {
  async create(invoiceData) {
    const {
      merchantId,
      corporateClientId,
      amount,
      currency,
      description,
      lineItems = [],
      poNumber,
      dueDate,
      paymentTerms = 'NET30'
    } = invoiceData;

    const db = getDatabase();

    // Generate invoice number
    const invoiceNumber = await this.generateInvoiceNumber(merchantId);

    // Calculate due date if not provided
    let calculatedDueDate = dueDate;
    if (!calculatedDueDate) {
      const termDays = this.getTermDays(paymentTerms);
      calculatedDueDate = new Date();
      calculatedDueDate.setDate(calculatedDueDate.getDate() + termDays);
    }

    // Create invoice
    const [invoice] = await db('invoices').insert({
      invoice_number: invoiceNumber,
      merchant_id: merchantId,
      corporate_client_id: corporateClientId,
      amount,
      currency,
      description,
      line_items: JSON.stringify(lineItems),
      issue_date: new Date(),
      due_date: calculatedDueDate,
      po_number: poNumber,
      status: 'pending',
      paid_amount: 0,
    }).returning('*');

    logger.info('Invoice created', {
      invoiceId: invoice.id,
      invoiceNumber: invoice.invoice_number,
      amount: invoice.amount,
      currency: invoice.currency,
    });

    return invoice;
  }

  async markAsPaid(invoiceId, paidAmount, paymentReference) {
    const db = getDatabase();

    const invoice = await db('invoices').where('id', invoiceId).first();
    if (!invoice) {
      throw new Error('Invoice not found');
    }

    const totalPaid = (invoice.paid_amount || 0) + paidAmount;
    const status = totalPaid >= invoice.amount ? 'paid' : 'partially_paid';

    const [updatedInvoice] = await db('invoices')
      .where('id', invoiceId)
      .update({
        paid_amount: totalPaid,
        status,
        paid_at: status === 'paid' ? new Date() : null,
      })
      .returning('*');

    // Update corporate client's outstanding balance
    await db('corporate_clients')
      .where('id', invoice.corporate_client_id)
      .decrement('outstanding_balance', paidAmount);

    logger.info('Invoice payment recorded', {
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      paidAmount,
      totalPaid,
      status,
      paymentReference,
    });

    return updatedInvoice;
  }

  async markAsOverdue() {
    const db = getDatabase();

    // Find invoices that are past due date
    const overdueInvoices = await db('invoices')
      .where('status', 'sent')
      .where('due_date', '<', new Date())
      .update({ status: 'overdue' })
      .returning('*');

    logger.info(`Marked ${overdueInvoices.length} invoices as overdue`);

    return overdueInvoices;
  }

  async generatePDF(invoiceId) {
    const db = getDatabase();

    const invoice = await db('invoices')
      .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
      .join('merchants', 'invoices.merchant_id', 'merchants.id')
      .where('invoices.id', invoiceId)
      .select(
        'invoices.*',
        'corporate_clients.company_name',
        'corporate_clients.company_email',
        'corporate_clients.company_address',
        'corporate_clients.contact_person',
        'merchants.business_name',
        'merchants.business_email',
        'merchants.business_address'
      )
      .first();

    if (!invoice) {
      throw new Error('Invoice not found');
    }

    // Generate PDF using pdf-lib or similar
    const pdfUrl = await this.generateInvoicePDF(invoice);

    // Update invoice with PDF URL
    await db('invoices')
      .where('id', invoiceId)
      .update({ pdf_url: pdfUrl });

    return pdfUrl;
  }

  async sendReminder(invoiceId) {
    const db = getDatabase();

    const invoice = await db('invoices')
      .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
      .where('invoices.id', invoiceId)
      .select(
        'invoices.*',
        'corporate_clients.company_name',
        'corporate_clients.contact_email',
        'corporate_clients.contact_person'
      )
      .first();

    if (!invoice) {
      throw new Error('Invoice not found');
    }

    // Calculate days overdue
    const daysOverdue = Math.floor((new Date() - new Date(invoice.due_date)) / (1000 * 60 * 60 * 24));

    // Send reminder email/SMS
    await this.sendReminderNotification(invoice, daysOverdue);

    logger.info('Invoice reminder sent', {
      invoiceId,
      invoiceNumber: invoice.invoice_number,
      daysOverdue,
      contactEmail: invoice.contact_email,
    });

    return true;
  }

  // Helper methods
  async generateInvoiceNumber(merchantId) {
    const db = getDatabase();
    
    // Get current year and month
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');

    // Get last invoice number for this merchant in current month
    const lastInvoice = await db('invoices')
      .where('merchant_id', merchantId)
      .whereRaw("DATE_PART('year', created_at) = ?", [year])
      .whereRaw("DATE_PART('month', created_at) = ?", [now.getMonth() + 1])
      .orderBy('created_at', 'desc')
      .first();

    let sequence = 1;
    if (lastInvoice) {
      const lastSequence = parseInt(lastInvoice.invoice_number.split('-')[2]) || 0;
      sequence = lastSequence + 1;
    }

    return `INV-${year}${month}-${String(sequence).padStart(4, '0')}`;
  }

  getTermDays(paymentTerms) {
    const termMap = {
      'NET15': 15,
      'NET30': 30,
      'NET60': 60,
      'NET90': 90,
    };
    return termMap[paymentTerms] || 30;
  }

  async generateInvoicePDF(invoice) {
    // In production, use a PDF generation library like puppeteer or pdf-lib
    // For now, return a mock URL
    const filename = `invoice_${invoice.invoice_number}_${Date.now()}.pdf`;
    return `/invoices/pdfs/${filename}`;
  }

  async sendReminderNotification(invoice, daysOverdue) {
    // In production, integrate with email/SMS service
    // For now, just log the reminder
    logger.info('Sending invoice reminder', {
      invoiceNumber: invoice.invoice_number,
      contactEmail: invoice.contact_email,
      daysOverdue,
    });

    // Email template would be sent here
    return true;
  }

  // Scheduled tasks
  async processOverdueInvoices() {
    try {
      const overdueInvoices = await this.markAsOverdue();
      logger.info(`Processed ${overdueInvoices.length} overdue invoices`);
      return overdueInvoices;
    } catch (error) {
      logger.error('Failed to process overdue invoices', { error: error.message });
      throw error;
    }
  }

  async sendScheduledReminders() {
    const db = getDatabase();

    try {
      // Find invoices that need reminders
      // 1. Due in 3 days (warning)
      // 2. Due today
      // 3. 7 days overdue
      // 4. 30 days overdue

      const reminderDates = [
        { days: 3, type: 'warning' },
        { days: 0, type: 'due_today' },
        { days: -7, type: 'overdue_7' },
        { days: -30, type: 'overdue_30' },
      ];

      for (const reminder of reminderDates) {
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() - reminder.days);
        targetDate.setHours(0, 0, 0, 0);

        const endDate = new Date(targetDate);
        endDate.setHours(23, 59, 59, 999);

        const invoices = await db('invoices')
          .join('corporate_clients', 'invoices.corporate_client_id', 'corporate_clients.id')
          .where('invoices.status', 'in', ['sent', 'overdue'])
          .whereBetween('invoices.due_date', [targetDate, endDate])
          .select('invoices.id', 'invoices.invoice_number');

        for (const invoice of invoices) {
          await this.sendReminder(invoice.id);
        }

        logger.info(`Sent ${invoices.length} ${reminder.type} reminders`);
      }
    } catch (error) {
      logger.error('Failed to send scheduled reminders', { error: error.message });
      throw error;
    }
  }
}

const invoiceService = new InvoiceService();

module.exports = { invoiceService };