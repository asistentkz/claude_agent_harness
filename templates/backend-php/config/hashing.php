<?php

// argon2id: 64 МиБ, 3 прохода, 1 поток (сборки PHP на libsodium принимают только один поток).
// Параметры едут в хеше: поднять их можно позже, вход пересчитает старые хеши.

return [
    'driver' => 'argon2id',
    'argon' => [
        'memory' => 65536,
        'threads' => 1,
        'time' => 3,
        'verify' => true,
    ],
    'rehash_on_login' => false,
];
