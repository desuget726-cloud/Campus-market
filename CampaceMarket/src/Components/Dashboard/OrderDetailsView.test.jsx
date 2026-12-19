import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import OrderDetailsView from './OrderDetailsView';

describe('OrderDetailsView', () => {
  it('labels a new pending order as awaiting payment and keeps verification in details', () => {
    const onVerifyPayment = vi.fn();
    render(
      <OrderDetailsView
        role="buyer"
        order={{
          id: 42,
          status: 'Pending',
          payment_status: 'Pending',
          payment_reference: 'TX-ORDER-42',
          title: 'Campus Textbook',
          price: '100.00',
          quantity: 1,
        }}
        onVerifyPayment={onVerifyPayment}
      />,
    );

    expect(screen.getByText('Order: Awaiting Payment')).toBeTruthy();
    expect(screen.queryByText('Order: Legacy order')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check payment status' }));
    expect(onVerifyPayment).toHaveBeenCalledOnce();
  });

  it('reserves the legacy label for unlinked pre-escrow records', () => {
    const { rerender } = render(
      <OrderDetailsView
        role="buyer"
        order={{ id: 41, status: 'Pending', payment_status: 'Pending', title: 'Old order' }}
      />,
    );

    expect(screen.getByText('Order: Legacy order')).toBeTruthy();

    rerender(
      <OrderDetailsView
        role="buyer"
        order={{ id: 43, status: 'Cancelled', payment_status: 'Failed', title: 'Cancelled order' }}
      />,
    );

    expect(screen.getByText('Order: Cancelled')).toBeTruthy();
    expect(screen.queryByText('Order: Legacy order')).toBeNull();
  });

  it('shows the receipt and handover confirmation for a paid order still in escrow', () => {
    const order = {
      id: 72,
      status: 'Processing',
      payment_status: 'Successful',
      title: 'Campus Textbook',
      price: '100.00',
      quantity: 1,
      fees: 10,
    };
    const onConfirmReceipt = vi.fn();

    render(
      <OrderDetailsView
        role="buyer"
        order={order}
        onConfirmReceipt={onConfirmReceipt}
        onViewReceipt={vi.fn()}
        onDownloadReceipt={vi.fn()}
        onPrintReceipt={vi.fn()}
      />,
    );

    expect(screen.getByText('Payment is confirmed. Funds are held securely until you confirm campus handover.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View Receipt' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Receipt / Handover' }));
    expect(onConfirmReceipt).toHaveBeenCalledWith(order);
  });
});
