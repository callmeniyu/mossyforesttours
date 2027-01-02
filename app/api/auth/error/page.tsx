"use client";

import { Suspense } from "react";
import { useSearchParams, useRouter } from "next/navigation";

function ApiAuthErrorContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const error = searchParams.get("error");

  const getErrorMessage = () => {
    switch (error) {
      case "email-already-in-use":
      case "OAuthAccountNotLinked":
        return "This email is already registered with Email & Password. Please log in with your password instead.";
      case "access_denied":
        return "You denied access to your Google account.";
      case "server_error":
      case "callback_error":
        return "We had a problem signing into your account. Please try again later.";
      default:
        return "An error occurred during authentication. Please try again.";
    }
  };

  return (
    <div className="max-w-md mx-auto mt-16 p-6 bg-white rounded-xl shadow-md font-poppins">
      <h1 className="text-2xl font-bold text-center mb-4 text-red-600">
        Authentication Error
      </h1>
      <p className="mb-6 text-sm text-gray-700 text-center">{getErrorMessage()}</p>
      <button
        onClick={() => router.push("/auth")}
        className="w-full bg-primary_green text-white py-2.5 rounded-lg hover:opacity-95 transition"
      >
        Back to Login
      </button>
    </div>
  );
}

export default function AuthErrorPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-md mx-auto mt-16 p-6 text-center text-sm text-gray-500">
          Loading...
        </div>
      }
    >
      <ApiAuthErrorContent />
    </Suspense>
  );
}
