import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

import AsyncStorage from "@react-native-async-storage/async-storage";

import { router } from "expo-router";

import {
  loginClient as apiLoginClient,
  loginOrganisation as apiLoginOrganisation,
  registerClient as apiRegisterClient,
  registerOrganisation as apiRegisterOrganisation,
} from "../services/api";

import {
  setAuthToken,
  setUnauthorizedHandler,
} from "../services/authToken";

const AuthContext = createContext(null);

const SESSION_KEY = "@joinziie_live_session";

export function AuthProvider({
  children,
}) {
  const [user, setUser] =
    useState(null);

  const [userType, setUserType] =
    useState(null);

  const [loading, setLoading] =
    useState(true);

  const signingOut =
    useRef(false);

  useEffect(() => {
    restoreSession();
  }, []);

  // Any API call that gets a 401 while signed in
  // (expired or rejected token) signs the account out.
  useEffect(() => {
    setUnauthorizedHandler(
      async () => {
        if (signingOut.current) {
          return;
        }

        signingOut.current = true;

        try {
          await signOut();

          router.replace("/sign-in");
        } catch (error) {
          console.error(
            "Could not sign out after 401:",
            error
          );
        } finally {
          signingOut.current = false;
        }
      }
    );

    return () =>
      setUnauthorizedHandler(null);
  }, []);

  const saveSession =
    async (
      account,
      type,
      token
    ) => {
      await AsyncStorage.setItem(
        SESSION_KEY,
        JSON.stringify({
          user: account,
          userType: type,
          token,
        })
      );
    };

  // Login and register responses are the account plus
  // a token. Keep the token out of the user object.
  const startSession =
    async (
      response,
      type
    ) => {
      const {
        token,
        ...account
      } = response || {};

      if (!token) {
        throw new Error(
          "Sign in failed: no session token returned."
        );
      }

      setAuthToken(token);

      setUser(
        account
      );

      setUserType(
        type
      );

      await saveSession(
        account,
        type,
        token
      );

      return account;
    };

  const restoreSession =
    async () => {
      try {
        const stored =
          await AsyncStorage.getItem(
            SESSION_KEY
          );

        if (!stored) {
          return;
        }

        const session =
          JSON.parse(stored);

        // Sessions saved before the API issued tokens
        // have no token, so they must sign in again.
        if (
          !session?.user ||
          !session?.userType ||
          !session?.token
        ) {
          await AsyncStorage.removeItem(
            SESSION_KEY
          );

          return;
        }

        setAuthToken(
          session.token
        );

        setUser(
          session.user
        );

        setUserType(
          session.userType
        );

      } catch (error) {
        console.error(
          "Could not restore Joinziie session:",
          error
        );

        await AsyncStorage.removeItem(
          SESSION_KEY
        );

      } finally {
        setLoading(false);
      }
    };

  const organisationLogin =
    async (
      email,
      password
    ) => {
      const organisation =
        await apiLoginOrganisation(
          email,
          password
        );

      return startSession(
        organisation,
        "organisation"
      );
    };

  const clientLogin =
    async (
      email,
      password
    ) => {
      const client =
        await apiLoginClient(
          email,
          password
        );

      const type =
        client.accountType ||
        "parent";

      return startSession(
        client,
        type
      );
    };

  const organisationRegister =
    async (details) => {
      const organisation =
        await apiRegisterOrganisation(
          details
        );

      return startSession(
        organisation,
        "organisation"
      );
    };

  const clientRegister =
    async (details) => {
      const client =
        await apiRegisterClient(
          details
        );

      return startSession(
        client,
        client.accountType ||
          "parent"
      );
    };

  const signOut =
    async () => {
      setAuthToken(null);

      await AsyncStorage.removeItem(
        SESSION_KEY
      );

      setUser(null);
      setUserType(null);
    };

  return (
    <AuthContext.Provider
      value={{
        user,
        userType,
        loading,
        organisationLogin,
        clientLogin,
        organisationRegister,
        clientRegister,
        signOut,
        restoreSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context =
    useContext(AuthContext);

  if (!context) {
    throw new Error(
      "useAuth must be used inside AuthProvider"
    );
  }

  return context;
}
