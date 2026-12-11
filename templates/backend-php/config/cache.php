<?php

// Файловый кеш: лимитер запросов (throttle), счётчик сбоев и хеш-заглушка входа переживают
// запросы — у php -S и Apache нет общей памяти между ними. Каталог — storage/framework/cache.

return [
    'default' => 'file',
    'stores' => [
        'file' => [
            'driver' => 'file',
            'path' => storage_path('framework/cache/data'),
            'lock_path' => storage_path('framework/cache/data'),
        ],
        'array' => ['driver' => 'array', 'serialize' => false],
    ],
    'prefix' => '',
    // в кеше только числа и массивы: объекты PHP из файла кеша не восстанавливаются
    'serializable_classes' => false,
];
