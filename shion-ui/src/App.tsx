import { useEffect } from 'react';
import { RouterProvider } from 'react-router/dom';
import { AppProviders } from '@/app-providers';
import router from '@/router';
import { startAuthSession } from '@/stores/auth';

export default function App() {
  useEffect(startAuthSession, []);
  return (
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  );
}
