Przenieś swoje ogrzewanie Viessmann do Homey. Niezależnie od tego, czy masz pompę ciepła, kocioł gazowy czy ogniwo paliwowe, możesz śledzić temperatury, tryb pracy oraz to, czy pracuje sprężarka lub palnik (z czasem pracy i liczbą uruchomień), zmieniać ustawienia ogrzewania i ciepłej wody, a resztą zajmą się twoje Flow.

Viessmann wymaga, aby każdy użytkownik utworzył własny, bezpłatny Client ID, więc start zajmuje około pięciu minut:
1. Zainstaluj aplikację i otwórz jej stronę ustawień w Homey. Znajdziesz tam link do portalu dla deweloperów Viessmann i adres przekierowania gotowy do skopiowania.
2. Zaloguj się do portalu dla deweloperów kontem ViCare i dodaj nowego klienta. Nazwij go Homey, wyłącz Google reCAPTCHA i wklej adres przekierowania dokładnie tak, jak jest pokazany. Viessmann pozwala na tylko jednego klienta na konto: jeśli już go masz (na przykład dla Home Assistant), użyj go i dodaj do niego adres przekierowania.
3. Skopiuj Client ID do ustawień aplikacji i zapisz go.
4. Dodaj nowe urządzenie, wybierz Viessmann ViCare i zaloguj się kontem ViCare.

Opcjonalnie: w „Dodaj urządzenie” są też Obieg grzewczy (termostat), Ciepła woda (termostat) i Pomieszczenie Smart Climate. Dodaj je tylko wtedy, gdy ich potrzebujesz, na przykład aby sterować obiegiem grzewczym lub ciepłą wodą przez Google Home albo głosem, dać obiegowi grzewczemu osobną strefę lub widzieć swoje pomieszczenia ViCare Smart Climate. Korzystają z tego samego logowania i aktualizacji twojego urządzenia ViCare, więc nie logujesz się ponownie.

Gdy coś nie działa:
- „Invalid redirection URI” podczas logowania: adres przekierowania w twoim kliencie Viessmann się nie zgadza. Wklej go ponownie z ustawień aplikacji.
- Logowanie działa, ale nie znaleziono urządzeń: sprawdź, czy twoja instalacja grzewcza jest widoczna w aplikacji ViCare i czy Client ID został zapisany przed dodaniem urządzenia.
- Urządzenie po pewnym czasie jest niedostępne: otwórz ustawienia urządzenia, wybierz Napraw i zaloguj się ponownie.
Strona ustawień aplikacji zawiera więcej wskazówek, a pomoc znajdziesz też na forum Homey Community.
