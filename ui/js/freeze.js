// Schutz vor „Prototype Pollution“: Object.prototype einfrieren, bevor
// irgendein anderer Code der Oberfläche läuft.
//
// Absichtlich hier statt mit Tauris Einstellung `freezePrototype`: Die gilt
// für jedes Fenster, also auch für die Discord-Anmeldeseite – deren Skripte
// brechen dann mit „Attempted to assign to readonly property“ ab und die
// Seite bleibt weiß.
'use strict';
Object.freeze(Object.prototype);
