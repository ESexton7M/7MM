import { GoogleLogin as GoogleLoginButton } from '@react-oauth/google';
import type { FC } from 'react';
import { useState } from 'react';

interface GoogleLoginProps {
  onCredential: (credential: string) => void;
  error?: string;
}

export const GoogleLogin: FC<GoogleLoginProps> = ({ onCredential, error }) => {
  const [buttonError, setButtonError] = useState<string | null>(null);
  const message = error || buttonError;

  return (
    <div className="flex flex-col items-center justify-center gap-4">
      <GoogleLoginButton
        onSuccess={(response) => {
          setButtonError(null);
          if (response.credential) onCredential(response.credential);
          else setButtonError('Google did not return a credential. Please try again.');
        }}
        onError={() => setButtonError('Google sign-in failed. Please try again.')}
        useOneTap
      />
      {message && (
        <div className="text-red-400 text-sm text-center" role="alert">
          {message}
        </div>
      )}
    </div>
  );
};

export default GoogleLogin;
