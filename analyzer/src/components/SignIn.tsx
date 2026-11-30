import type { FC } from 'react';
import Header from './Header';
import GoogleLogin from './GoogleLogin';
import { AnimatedSection } from '../hooks/useAnimations';

interface SignInProps {
  onCredential: (credential: string) => void;
  error?: string;
  busy?: boolean;
}

const SignIn: FC<SignInProps> = ({ onCredential, error, busy }) => (
  <div className="min-h-screen bg-gray-900 text-gray-200 p-3 sm:p-4 md:p-6 lg:p-8">
    <div className="max-w-7xl mx-auto space-y-6 md:space-y-8">
      <Header />
      <AnimatedSection delay={200}>
        <div className="flex flex-col items-center justify-center mt-6 sm:mt-8">
          <div className="card p-6 sm:p-8 w-full max-w-md">
            <h2 className="text-xl sm:text-2xl font-bold text-center mb-4 sm:mb-6">Sign in to continue</h2>
            <div className="flex justify-center">
              {busy ? (
                <p className="text-indigo-300 animate-pulse">Signing in...</p>
              ) : (
                <GoogleLogin onCredential={onCredential} error={error} />
              )}
            </div>
          </div>
        </div>
      </AnimatedSection>
    </div>
  </div>
);

export default SignIn;
